import { resolveWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { randomUUID } from 'node:crypto';
import type { AgentConversationOpener, AgentLaunchEnvironment, AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import {
    readAgentExecutionRunCapabilities,
    readAgentPrimaryRuntime,
    readAgentSessionCapabilities,
    type AgentSessionCapabilities,
} from '@/plugins/projection/registry/agentContributionDefinition';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import {
    type BackendExecutionSurfaces,
    type CliEngineAdapter,
    type CliRuntimeCore,
    type EngineResolutionAgent,
    type EngineResolutionBackend,
    type CreateCliExecutionRunBackendParams,
} from '../engineRegistryTypes';
import type {
    BackendRuntimeOwnerResolution,
    NativeAgentSessionRunToolBinding,
} from '../engineRegistryTypes';
import type { RuntimeRegistryBackendEngineEntry } from './runtimeOwnerResolution';
import {
    composeNativeAgentSessionRuntimeContext,
    createNativeAgentRuntimeSessionPlan,
    createNativeAgentSessionHostServices,
    createNativeAgentUsageAccountingWitnessResolver,
    resolveNativeAgentSessionNativeHomeService,
    resolveAgentSessionMcpLaunchConfigs,
    readConfiguredExternalSessionProviderOps,
} from './nativeAgentSession';
import { createExecutionRunHelperObserver } from '@/agent/runtime/identity/metadata/executionRunHelperObservation';
import { readPluginSessionsSubagentObservation } from '@/session/services/pluginSessionsInventory';
import { createNativeAgentSessionHostServiceOwners } from './nativeAgentSessionHostServiceOwners';
import { createNativeAgentSessionPublications } from './nativeAgentSessionPublications';
import {
    bindNativeAgentSessionServices,
    createNativeAgentCurrentSessionUiServices,
    createNativeAgentSessionServices,
} from './nativeAgentSessionInteractions';
import {
    createNativeAgentExecutionRunHostRuntime,
    createNativeAgentExecutionRunContextLeaseFactory,
    createNativeAgentSessionInteractionHostRuntime,
    createRunScopedWorkStateService,
    type NativeAgentRuntimeLeaseIdentity,
    type NativeAgentSessionContextLeaseFactory,
} from '@/agent/runtime/bridges/executionRun/nativeAgentExecutionRun';
import { decideExecutionRunRolePolicy } from '@/agent/runtime/bridges/executionRun/rolePolicy';
import { bindReviewRunActionAdmission } from '@/agent/runtime/bridges/executionRun/reviewRunActionAdmission';
import { readSavedReviewDocument } from '@/agent/executionRuns/profiles/review/savedReviewDocument';
import { createLazyExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/hostRuntime/lazy';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import { resolveAgentSessionRealtimeVoiceAuthority } from '@/agent/runtime/session/realtime/resolveAgentSessionRealtimeVoiceAuthority';
import type {
    PluginRuntimeAuthoritySnapshotV1,
} from '@/plugins/runtime/lifecycle/activation/runtimeAuthority';
import type { ExternalSessionHostOperationPortFactory } from './types';
import type {
    AgentSessionRealtimeVoiceAuthority,
} from '@/agent/runtime/session/realtime/registerAgentSessionRealtimeVoiceRpc';
import type {
    CreateAgentInvocationServices,
} from '@/plugins/runtime/invocation/services/types';
import type {
    DaemonAgentRuntimeTurnContributionsBridge,
} from '@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge';
import type {
    SessionModelTransitionProviderTargetAuthorizer,
} from '@/providers/sessions/authorizeSessionModelTransitionTarget';
import { transformAgentRequestThroughPluginHooks } from '@/plugins/runtime/hooks/execution/dispatchAgentTurnHooks';
import { createPluginInvocationPresentation } from '@/plugins/runtime/invocation/services/interactions';
import { createPublicAcpRuntimeProtocols } from '@/agent/acp/runtime/publicSession/createPublicAcpRuntimeProtocols';
import { readRunnerDaemonMemberTranscriptFilesystem } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { createRunScopedExecutionPermissionHandler } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import { resolveExecutionRunPermissionInteractionMode } from '@/agent/executionRuns/policy/executionRunPermissionInteractionPolicy';
import { createExecutionRunCodedError } from '@/agent/runtime/bridges/executionRun/errors';
import { resolveAgentToolsDelivery } from '@/agent/tools/happierTools/runtime/resolveAgentToolsDelivery';
import type { PublicAcpHostLaunchResolver } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { createHostTerminalTranscriptFollowService } from '@/agent/runtime/session/terminal/transcriptFollow';
import { HostTerminalTranscriptFollowAdmissionError } from '@/agent/runtime/session/terminal/contract';
import { createExternalSessionTerminalFollowProjector } from '@/session/external/terminalFollowProjection';
import { shareSessionCommittedTranscriptLocalIds } from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline';
import { projectRuntimeTranscriptEvent } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { logger } from '@/ui/logger';
import { readClaimedWorkflowBootstrap } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readRunRequesterAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRestrictedRunStartProjectV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { createRunnerAgentProjectLaunchInvocation } from '@/daemon/agentRuntime/runnerAgentProjectLaunch';
import { withExecutionRunHostRuntimeCleanup } from '@/agent/runtime/bridges/executionRun/hostRuntime/cleanup';
import { withAgentEphemeralRunIsolation } from '@/agent/runtime/bridges/executionRun/runtime/isolation';
import { issueAgentNativeLaunchQualifierForHost } from '@/plugins/runtime/invocation/services/exec';
import { readAgentRuntimeMaxInputUnicodeCharacters } from '@/capabilities/probes/agentRuntimeInputCapacity';

export function resolveSessionOwnedRunToolPolicy(params: Readonly<{
    options: Pick<CreateCliExecutionRunBackendParams, 'permissionMode' | 'workspaceWrites' | 'start' | 'causalPermissionAuthority'> & Partial<Pick<CreateCliExecutionRunBackendParams, 'cwd'>>;
    parentMetadata: Parameters<typeof readSessionWorkspaceWritesV1>[0];
    agentId: string;
}>): Parameters<typeof createRunScopedExecutionPermissionHandler>[0]['toolPolicy'] {
    const { options } = params;
    return {
        permissionMode: options.permissionMode,
        cwd: options.cwd,
        backendId: params.agentId,
        workspaceWrites: resolveWorkspaceWritesV1(readSessionWorkspaceWritesV1(params.parentMetadata), options.workspaceWrites),
        allowedTools: options.start?.allowedTools,
        unlistedTools: options.start?.unlistedTools,
        ...(Object.hasOwn(options, 'causalPermissionAuthority') ? { causalPermissionAuthority: options.causalPermissionAuthority } : {}),
    };
}

export async function resolveBackendRuntimeCore(params: Readonly<{
    backend: EngineResolutionBackend;
    agent: EngineResolutionAgent;
    executionSurfaces: BackendExecutionSurfaces;
    runtimeOwner: BackendRuntimeOwnerResolution;
    engineEntry?: RuntimeRegistryBackendEngineEntry;
    runtimeRegistry: ResolvedExecutablePluginRuntimeRegistry | null;
    resolveCurrentPluginMaterializationRef?: NonNullable<
        ResolvedExecutablePluginRuntimeRegistry['resolveCurrentPluginMaterializationRef']
    >;
    resolveCurrentMediatorContributionMaterializationRef?: NonNullable<
        ResolvedExecutablePluginRuntimeRegistry['resolveCurrentMediatorContributionMaterializationRef']
    >;
    nativeAgentRuntimeVoiceAuthority?:
        AgentSessionRealtimeVoiceAuthority | null;
    happyHomeDir?: string;
    nativeAgentRuntime?: AgentRuntime | null;
    startupRuntimeDescriptorV1?: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionOpenRequest['runtimeDescriptorV1'];
    createNativeAgentRuntime?: import('./types').RunnerAgentSessionRuntimeSource['createRuntime'];
    prepareNativeAgentRuntimeSource?: (params: Readonly<{
        sessionId: string;
        signal: AbortSignal;
    }>) => Promise<void>;
    prepareNativeProviderBindingReplacement?: import('./types').RunnerAgentSessionRuntimeSource['prepareProviderBindingReplacement'];
    prepareNativeManagedProviderBinding?: NonNullable<
        import('./types').RunnerAgentSessionRuntimeSource[
            'prepareManagedProviderBinding'
        ]
    >;
    prepareNativeTeamCredentialProviderBinding?: NonNullable<
        import('./types').RunnerAgentSessionRuntimeSource[
            'prepareTeamCredentialProviderBinding'
        ]
    >;
    managedProviderRunServices?: import('./types').RunnerAgentSessionRuntimeSource['managedProviderRunServices'];
    createNativeAgentInvocationServices?: CreateAgentInvocationServices;
    nativeAgentScmCommandRunner?: import('@/scm/runtime').ScmCommandRunner;
    nativeAgentScmCheckpointPhaseRunner?: import('@/scm/checkpoints/repositoryCheckpointPhaseWire').RepositoryCheckpointPhaseRunner;
    authorizeNativeAgentNewTurn?: NonNullable<
        import('./types').RunnerAgentSessionRuntimeSource[
            'authorizeNewTurn'
        ]
    >;
    endNativeAgentTurn?: (turnId: string) => Promise<void>;
    nameNativeAgentSelfStartedTurn?: (turnId: string, whose: 'own' | 'nobody') => Promise<void>;
    retireNativeAgentRuntimeSource?: () => Promise<void>;
    attestNativeAgentSessionOpen?: NonNullable<
        import('./types').RunnerAgentSessionRuntimeSource[
            'attestSessionOpen'
        ]
    >;
    daemonTurnContributionsBridge?:
        DaemonAgentRuntimeTurnContributionsBridge;
    daemonModelTransitionAuthorizer?:
        SessionModelTransitionProviderTargetAuthorizer;
    externalSessionHostOperations?: ExternalSessionHostOperationPortFactory | null;
    managedServiceEndpointReadPort?: NonNullable<
        import('./types').RunnerAgentSessionRuntimeSource[
            'managedServiceEndpointReadPort'
        ]
    >;
    managedServicesCustodyPort?: NonNullable<
        import('./types').RunnerAgentSessionRuntimeSource[
            'managedServicesCustodyPort'
        ]
    >;
    resolveProviderCliAttachManagedServiceAccess?: import('./types').RunnerAgentSessionRuntimeSource['resolveProviderCliAttachManagedServiceAccess'];
    nativeAgentRuntimeIdentity?: Readonly<{
        pluginId: string;
        pluginVersion: string;
        agentId: string;
        localAgentId?: string;
        occurrenceId: string;
        sourceCustody?: import('@happier-dev/protocol').PluginSourceCustodyV1;
        immutableGenerationId?: string | null;
        runtimeAuthority?: PluginRuntimeAuthoritySnapshotV1;
        retirementSignal?: AbortSignal;
        isCurrent(): boolean;
    }>;
    nativeAgentSessionCapabilities?: AgentSessionCapabilities;
    nativeAgentTerminalHostOwner?: 'startup' | 'runtime';
    nativeAgentRetainedTerminalRecovery?: import('./types').RunnerAgentSessionRuntimeSource['startupRetainedTerminalRecovery'];
    nativeAgentPolicyAgentId?: string;
    nativeAgentSessionProjection?: NonNullable<
        Parameters<typeof createNativeAgentRuntimeSessionPlan>[0]['sessionProjection']
    >;
    resolveNativeAgentAcpHostLaunch?: PublicAcpHostLaunchResolver;
    nativeAgentAcpRuntimeDefinition?: Parameters<typeof createPublicAcpRuntimeProtocols>[0]['runtimeDefinition'];
    nativeAgentSessionConfigurationDefaults?: Parameters<typeof createPublicAcpRuntimeProtocols>[0]['configurationDefaults'];
}>): Promise<CliEngineAdapter | null> {
    const selectedOwnerKind = params.runtimeOwner.selected?.kind ?? null;
    if (!selectedOwnerKind) {
        return null;
    }
    const resolveCurrentPluginMaterializationRef =
        params.resolveCurrentPluginMaterializationRef
        ?? params.runtimeRegistry?.resolveCurrentPluginMaterializationRef;
    const resolveCurrentMediatorContributionMaterializationRef =
        params.resolveCurrentMediatorContributionMaterializationRef
        ?? params.runtimeRegistry?.resolveCurrentMediatorContributionMaterializationRef;

    if (selectedOwnerKind === 'plugin_engine') {
        const readOnlyPermissionModeConfigOptionId = params.resolveNativeAgentAcpHostLaunch
            ? undefined
            : readAgentPrimaryRuntime(params.agent.richDefinition?.definition)?.readOnlyPermissionModeConfigOptionId;
        const runtimeRegistry = params.runtimeRegistry;
        const engineEntry = params.engineEntry;
        if ((runtimeRegistry && engineEntry)
            || (
                (params.nativeAgentRuntime || params.createNativeAgentRuntime)
                && params.nativeAgentRuntimeIdentity
            )) {
            const nativeAgentRuntime = params.nativeAgentRuntime ?? null;
            if (nativeAgentRuntime || params.createNativeAgentRuntime) {
                const nativeIdentity = params.nativeAgentRuntimeIdentity ?? engineEntry;
                if (!nativeIdentity) {
                    throw new Error('Native Agent runtime identity is unavailable');
                }
                const agentRetirementSignal =
                    nativeIdentity.retirementSignal
                    ?? engineEntry?.retirementSignal;
                const agentSessionRealtimeVoiceAuthority =
                    params.nativeAgentRuntimeVoiceAuthority
                    ?? (params.agent.identity && nativeIdentity.sourceCustody
                        ? resolveAgentSessionRealtimeVoiceAuthority({
                            runtimeRegistry: params.runtimeRegistry,
                            policyAgentRef: params.agent.identity,
                            agentRuntimeIdentity: {
                                ...nativeIdentity,
                                sourceCustody: nativeIdentity.sourceCustody,
                            },
                            ...(agentRetirementSignal
                                ? { agentRetirementSignal }
                                : {}),
                        })
                        : null);
                const runtimeCore: CliRuntimeCore = Object.freeze({
                    async createSessionRuntime(sessionParams: unknown) {
                        const plan =
                            await createNativeAgentRuntimeSessionPlan({
                            ...(params.createNativeAgentRuntime
                                ? {
                                    createRuntime:
                                        params.createNativeAgentRuntime,
                                }
                                : { runtime: nativeAgentRuntime! }),
                            identity: nativeIdentity,
                            scmCommandRunner: params.nativeAgentScmCommandRunner ?? runtimeRegistry?.scmCommandRunner,
                            ...(params.nativeAgentScmCheckpointPhaseRunner
                                ? { scmCheckpointPhaseRunner: params.nativeAgentScmCheckpointPhaseRunner } : {}),
                            pluginMcpRuntimeRegistry: runtimeRegistry ?? undefined,
                            ...(runtimeRegistry?.resolveServerFeaturesSnapshot
                                ? {
                                    resolveServerFeaturesSnapshot:
                                        runtimeRegistry.resolveServerFeaturesSnapshot,
                                }
                                : {}),
                            ...(resolveCurrentPluginMaterializationRef
                                ? {
                                    resolveCallerMaterialization: () => (
                                        resolveCurrentPluginMaterializationRef(
                                            nativeIdentity.pluginId,
                                        )
                                    ),
                                }
                                : {}),
                            ...(resolveCurrentPluginMaterializationRef
                                ? {
                                    isMediatorPluginCurrent: (pluginId: string) => (
                                        resolveCurrentPluginMaterializationRef(pluginId) !== null
                                    ),
                                }
                                : {}),
                            ...(resolveCurrentMediatorContributionMaterializationRef
                                ? {
                                    isMediatorContributionCurrent: (mediator: Readonly<{
                                        pluginId: string;
                                        contributionLocalId: string;
                                    }>) => (
                                        resolveCurrentMediatorContributionMaterializationRef(mediator) !== null
                                    ),
                                }
                                : {}),
                            ...(params.prepareNativeAgentRuntimeSource
                                ? {
                                    prepareRuntimeSource:
                                        params.prepareNativeAgentRuntimeSource,
                                }
                                : {}),
                            backend: params.backend,
                            agent: params.agent,
                            ...(params.nativeAgentSessionCapabilities
                                ? { sessionCapabilities: params.nativeAgentSessionCapabilities }
                                : {}),
                            ...(params.nativeAgentPolicyAgentId
                                ? { policyAgentId: params.nativeAgentPolicyAgentId }
                                : {}),
                            ...(params.nativeAgentSessionProjection
                                ? { sessionProjection: params.nativeAgentSessionProjection }
                                : {}),
                            ...(params.resolveNativeAgentAcpHostLaunch
                                ? { resolveAcpHostLaunch: params.resolveNativeAgentAcpHostLaunch }
                                : {}),
                            readOnlyPermissionModeConfigOptionId,
                            ...(params.nativeAgentAcpRuntimeDefinition
                                ? { acpRuntimeDefinition: params.nativeAgentAcpRuntimeDefinition }
                                : {}),
                            ...(params.nativeAgentSessionConfigurationDefaults
                                ? { acpSessionConfigurationDefaults: params.nativeAgentSessionConfigurationDefaults }
                                : {}),
                            executionSurfaces: params.executionSurfaces,
                            terminalHostOwner: params.nativeAgentTerminalHostOwner,
                            retainedTerminalRecovery: params.nativeAgentRetainedTerminalRecovery,
                            externalSessionHostOperations:
                                params.externalSessionHostOperations,
                            managedServiceEndpointReadPort:
                                params.managedServiceEndpointReadPort,
                            managedServicesCustodyPort:
                                params.managedServicesCustodyPort,
                            resolveProviderCliAttachManagedServiceAccess:
                                params.resolveProviderCliAttachManagedServiceAccess,
                            prepareProviderBindingReplacement: params.prepareNativeProviderBindingReplacement,
                            ...(params.prepareNativeManagedProviderBinding
                                ? {
                                    prepareManagedProviderBinding:
                                        params.prepareNativeManagedProviderBinding,
                                }
                                : {}),
                            ...(params.prepareNativeTeamCredentialProviderBinding
                                ? {
                                    prepareTeamCredentialProviderBinding:
                                        params.prepareNativeTeamCredentialProviderBinding,
                                }
                                : {}),
                            ...(params.managedProviderRunServices ? { managedProviderRunServices: params.managedProviderRunServices } : {}),
                            createSessionHostServiceOwners: ({
                                hostRuntimeParams,
                                sessionId,
                                directory,
                                signal,
                            }) => createNativeAgentSessionHostServiceOwners({
                                runtimeRegistry,
                                identity: nativeIdentity,
                                backend: params.backend,
                                agent: params.agent,
                                hostSession: {
                                    session: hostRuntimeParams.session,
                                    machineId: hostRuntimeParams.machineId,
                                    resolveAccountSettingsSnapshot: hostRuntimeParams.resolveAccountSettingsSnapshot,
                                    ...(hostRuntimeParams.accountSettings !== undefined
                                        ? { accountSettings: hostRuntimeParams.accountSettings }
                                        : {}),
                                    ...(hostRuntimeParams.accountSettingsAuthority
                                        ? { accountSettingsAuthority: hostRuntimeParams.accountSettingsAuthority }
                                        : {}),
                                    permissionHandler: hostRuntimeParams.permissionHandler,
                                    readResolvedMcpServers: () => hostRuntimeParams.resolvedMcpServers ?? [],
                                    resolveMcpToolNaming: hostRuntimeParams.resolveMcpToolNaming,
                                },
                                ...(hostRuntimeParams.currentTerminalMetadata
                                    ? { currentTerminalMetadata: hostRuntimeParams.currentTerminalMetadata }
                                    : {}),
                                ...(hostRuntimeParams.memberTranscriptFilesystem
                                    ? { memberTranscriptFilesystem: hostRuntimeParams.memberTranscriptFilesystem }
                                    : {}),
                                sessionId,
                                directory,
                                signal,
                                ...(params.nativeAgentRuntimeIdentity
                                    ?.runtimeAuthority
                                    ? {
                                        runtimeAuthority:
                                            params.nativeAgentRuntimeIdentity
                                                .runtimeAuthority,
                                    }
                                    : {}),
                                ...(params.happyHomeDir
                                    ? { happyHomeDir: params.happyHomeDir }
                                    : {}),
                            }),
                            ...(
                                params.createNativeAgentInvocationServices
                                ? {
                                    createInvocationServices: ({
                                        correlationId,
                                        cwd,
                                        environment,
                                        agentCliLaunch,
                                        providerBindingActive,
                                        signal,
                                        session,
                                        readActiveTurnAdmissionWitness,
                                    }) =>
                                        params
                                            .createNativeAgentInvocationServices!({
                                                pluginId:
                                                    nativeIdentity.pluginId,
                                                pluginVersion:
                                                    nativeIdentity
                                                        .pluginVersion,
                                                agentId:
                                                    nativeIdentity.agentId,
                                                occurrenceId:
                                                    nativeIdentity.occurrenceId,
                                                correlationId,
                                                cwd,
                                                environment,
                                                ...(agentCliLaunch ? { agentCliLaunch } : {}),
                                                providerBindingActive,
                                                signal,
                                                session,
                                                readActiveTurnAdmissionWitness,
                                                isOccurrenceCurrent:
                                                    nativeIdentity.isCurrent,
                                            }),
                                }
                                : runtimeRegistry?.createAgentInvocationServices
                                    && engineEntry
                                ? {
                                createInvocationServices: ({ correlationId, cwd, environment, agentCliLaunch, providerBindingActive, signal, session, readActiveTurnAdmissionWitness }) => (
                                    runtimeRegistry.createAgentInvocationServices!({
                                        pluginId: engineEntry.pluginId,
                                        pluginVersion: engineEntry.pluginVersion,
                                        agentId: engineEntry.agentId,
                                        occurrenceId: engineEntry.occurrenceId,
                                        correlationId,
                                        cwd,
                                        environment,
                                        ...(agentCliLaunch ? { agentCliLaunch } : {}),
                                        providerBindingActive,
                                        signal,
                                        session,
                                        readActiveTurnAdmissionWitness,
                                        isOccurrenceCurrent: engineEntry.isCurrent,
                                    })
                                ),
                            }
                                : {}),
                            ...(agentRetirementSignal
                                ? { generationSignal: agentRetirementSignal }
                                : {}),
                            ...(agentSessionRealtimeVoiceAuthority
                                ? { agentSessionRealtimeVoiceAuthority }
                                : {}),
                            ...(params.authorizeNativeAgentNewTurn
                                ? {
                                    authorizeNewTurn:
                                        params.authorizeNativeAgentNewTurn,
                                }
                                : {}),
                            ...(params.endNativeAgentTurn ? { endTurn: params.endNativeAgentTurn } : {}),
                            ...(params.nameNativeAgentSelfStartedTurn ? { nameSelfStartedTurn: params.nameNativeAgentSelfStartedTurn } : {}),
                            ...(params.retireNativeAgentRuntimeSource
                                ? {
                                    retireRuntimeSource:
                                        params
                                            .retireNativeAgentRuntimeSource,
                                }
                                : {}),
                            ...(params.attestNativeAgentSessionOpen
                                ? {
                                    attestSessionOpen:
                                        params
                                            .attestNativeAgentSessionOpen,
                                }
                                : {}),
                            transformAgentRequest: params.daemonTurnContributionsBridge
                                ? async (transformParams) =>
                                    await params.daemonTurnContributionsBridge!
                                        .transformAgentRequest(transformParams)
                                : async (transformParams) =>
                                    await transformAgentRequestThroughPluginHooks(
                                        transformParams.payload,
                                        transformParams.signal
                                            ? { signal: transformParams.signal }
                                            : undefined,
                                    ),
                            sessionInput: (() => {
                                const input = buildPluginSessionBindingInput(sessionParams);
                                return params.startupRuntimeDescriptorV1
                                    ? { ...input, bootstrap: { ...input.bootstrap, runtimeDescriptorV1: params.startupRuntimeDescriptorV1 } }
                                    : input;
                            })(),
                        });
                        if (
                            !params.daemonTurnContributionsBridge
                            && !params.daemonModelTransitionAuthorizer
                        ) return plan;
                        return {
                            ...plan,
                            deps: {
                                ...plan.deps,
                                ...(params.daemonModelTransitionAuthorizer
                                    ? {
                                        daemonModelTransitionAuthorizer:
                                            params
                                                .daemonModelTransitionAuthorizer,
                                    }
                                    : {}),
                                sessionLoopLifecycleDeps: {
                                    ...plan.deps
                                        ?.sessionLoopLifecycleDeps,
                                    ...(params.daemonTurnContributionsBridge
                                        ? {
                                            daemonTurnContributionsBridge:
                                                params
                                                    .daemonTurnContributionsBridge,
                                        }
                                        : {}),
                                },
                            },
                        };
                    },
                    createExecutionRunBackend(options) {
                        if (options.actionRequestAttributionV1) options = { ...options,
                            actionRequestAttributionV1: materializeActionRequestAttributionV1(options.actionRequestAttributionV1) };
                        const host = options.scope === 'session_owned' ? options.sessionInteractionHost : undefined;
                        if (options.scope === 'session_owned' && !host) {
                            throw Object.assign(
                                new Error('Execution-run parent Session host custody is unavailable'),
                                { code: 'execution_run_interaction_unavailable' },
                            );
                        }
                        if (!nativeAgentRuntime) {
                            const createRuntime = params.createNativeAgentRuntime;
                            if (!createRuntime) throw new Error('Daemon execution-run runtime is unavailable');
                            const lazy = createLazyExecutionRunHostRuntime({
                                async resolveRuntime() {
                                    const signal = agentRetirementSignal
                                        ? AbortSignal.any([lazy.getRuntimeLifetimeSignal(), agentRetirementSignal])
                                        : lazy.getRuntimeLifetimeSignal();
                                    signal.throwIfAborted();
                                    if (!nativeIdentity.isCurrent()) throw new Error('Native Agent runtime generation retired');
                                    if (host) await params.prepareNativeAgentRuntimeSource?.({ sessionId: host.session.sessionId, signal });
                                    signal.throwIfAborted();
                                    if (!nativeIdentity.isCurrent()) throw new Error('Native Agent runtime generation retired');
                                    const runtime = await createRuntime({ signal });
                                    signal.throwIfAborted();
                                    if (!nativeIdentity.isCurrent()) throw new Error('Native Agent runtime generation retired');
                                    const adapter = await resolveBackendRuntimeCore({ ...params, nativeAgentRuntime: runtime });
                                    signal.throwIfAborted();
                                    const run = adapter?.runtimeCore.createExecutionRunBackend(options);
                                    if (!run) throw new Error('Native Agent execution-run runtime is unavailable');
                                    return run;
                                },
                            });
                            return lazy;
                        }
                        const runtimeLease: NativeAgentRuntimeLeaseIdentity = engineEntry ?? Object.freeze({
                            pluginId: nativeIdentity.pluginId,
                            pluginVersion: nativeIdentity.pluginVersion,
                            agentId: nativeIdentity.agentId,
                            localAgentId: params.nativeAgentRuntimeIdentity?.localAgentId
                                ?? params.agent.identity?.localId
                                ?? nativeIdentity.agentId,
                            occurrenceId: nativeIdentity.occurrenceId,
                            isCurrent: nativeIdentity.isCurrent,
                        });
                        options.onToolNormalizationSource?.({
                            protocol: 'native',
                            agent: { pluginId: runtimeLease.pluginId, localId: runtimeLease.localAgentId },
                        });
                        const baseCreateRunInvocationServices = runtimeRegistry?.createAgentInvocationServices
                            ? runtimeRegistry.createAgentInvocationServices.bind(runtimeRegistry)
                            : params.createNativeAgentInvocationServices;
                        const projectInvocations = new Set<ReturnType<typeof createRunnerAgentProjectLaunchInvocation>>();
                        const createInvocationServices: CreateAgentInvocationServices | undefined = baseCreateRunInvocationServices
                            ? async input => {
                                const project = options.projectLaunchContext;
                                const captured = project?.forRunLifetime?.(input.signal) ?? project;
                                const projectSetupOperation = options.resolveProjectSetupOperation?.() ?? captured?.operation ?? options.projectSetupOperation;
                                const runInput = { ...input,
                                    ...(options.presetAgentCliEnvironment
                                        ? { presetAgentCliEnvironment: options.presetAgentCliEnvironment } : {}),
                                    ...(options.readApprovalProfileSelection ? { readApprovalProfileSelection: options.readApprovalProfileSelection } : {}),
                                    ...(options.onProjectSetupQuestion ? { onProjectSetupQuestion: options.onProjectSetupQuestion } : {}) };
                                const operationInput = projectSetupOperation ? { ...runInput, projectSetupOperation } : runInput;
                                const workflowInput = options.workflowActionContext
                                    ? { ...operationInput, workflowActionContext: options.workflowActionContext } : operationInput;
                                if (!captured) return await baseCreateRunInvocationServices(workflowInput);
                                const { createRunnerAgentProjectLaunchInvocation } = await import('@/daemon/agentRuntime/runnerAgentProjectLaunch');
                                const nativeOperation = await captured.prepareNativeOperation?.(input.cwd, input.signal, input.correlationId);
                                const authorization = options.scope === 'detached' ? readRunRequesterAuthorization(captured.ingress) : undefined;
                                const content = options.start?.broughtContent;
                                const admittedProject = readRestrictedRunStartProjectV1(content, input.cwd);
                                const bootstrap = options.scope === 'detached' ? captured.ingress?.requesterSessionBootstrap ?? captured.requester?.bootstrap : undefined;
                                const heldWorkflow = bootstrap?.credentials.heldWorkflowRun || bootstrap?.credentials.pressedWorkflowRun
                                    ? bootstrap : undefined;
                                // A guest's started Workflow carries its own material: they left no sign-in here that could open a Project.
                                const requester = captured.ingress?.admittedHostWorkflowRequester;
                                const claimed = options.scope === 'detached' && requester
                                    ? readClaimedWorkflowBootstrap(captured.ingress, captured.ingress?.localActionContext?.executionRunWorkflowRunId) : undefined;
                                const claimedGuest = claimed && claimed.attribution.accountId !== requester?.custodianAccountId ? claimed : undefined;
                                const foreign = authorization?.binding.custodianAccountId !== authorization?.binding.accountId;
                                const signed = foreign ? authorization?.binding : undefined;
                                const scoped = heldWorkflow && (admittedProject || heldWorkflow.settingsWithheld)
                                    ? { accountId: heldWorkflow.attribution.accountId, mode: heldWorkflow.accountEncryptionMode }
                                    : signed && (admittedProject || signed.accountEncryptionMode === 'e2ee')
                                        ? { accountId: signed.accountId, mode: signed.accountEncryptionMode }
                                        : claimedGuest
                                            ? { accountId: claimedGuest.attribution.accountId,
                                                mode: claimedGuest.credentials.heldWorkflowRun ? 'e2ee' as const : 'plain' as const }
                                            : undefined;
                                const mode = scoped?.mode;
                                const publishRunTranscript = options.start?.publishDetachedRunTranscript;
                                const invocation = createRunnerAgentProjectLaunchInvocation({ ...captured, cwd: input.cwd, signal: input.signal,
                                    ...(scoped ? { scopedSession: {
                                        accountId: scoped.accountId, onlyAgreedSetup: true,
                                        startNames: options.admittedSecretEnvironmentNames,
                                        ...(admittedProject && mode ? { async readProject(signal: AbortSignal) {
                                            const host = await captured.resolveScopedProjectLaunchPorts?.(signal);
                                            if (!host) throw createExecutionRunCodedError('project_finite_execution_unavailable', 'Project native launch context is unavailable');
                                            return { host, project: admittedProject, accountId: scoped.accountId,
                                                accountMode: mode, requesterIdentity: nativeOperation?.requesterIdentity };
                                        } } : {}),
                                    } } : {}),
                                    ...(projectSetupOperation ? { operation: projectSetupOperation } : {}),
                                    ...(host ? { sessionId: host.session.sessionId } : {}),
                                    ...(options.scope === 'detached' && publishRunTranscript ? { onSetupLeftOut(message: string) {
                                        void publishRunTranscript(runtimeLease.agentId, { type: 'event', id: randomUUID(), data: { type: 'message', message } })
                                            .catch(() => logger.warn('[NativeAgentRun] The line about the setup steps left out could not be written'));
                                    } } : {}),
                                    readRunRequest: () => options.actionRequestAttributionV1,
                                    isCurrent: async () => input.isOccurrenceCurrent() && await captured.isCurrent() });
                                projectInvocations.add(invocation);
                                try { return await baseCreateRunInvocationServices({ ...workflowInput,
                                    ...(captured.ingress ? { approvalContext: {
                                        ...buildActionExecutorContextForRpc({ ...captured.ingress, signal: input.signal }),
                                        ...(options.reviewVerification ? { reviewVerification: options.reviewVerification } : {}),
                                    } } : {}),
                                    ...(nativeOperation ? { nativeOperation } : {}),
                                    prepareAgentNativeLaunch: (signal, cwd, environment, prepareMemberProjectAccess) =>
                                        invocation.prepareAgentNativeLaunch(AbortSignal.any([signal, input.signal]), cwd, environment, prepareMemberProjectAccess) }); }
                                catch (error) { projectInvocations.delete(invocation); await invocation.disposeProjectAgentLaunch(); throw error; }
                            }
                            : undefined;
                        // Both attached and detached Review/Judge Runs consume their own Action admission.
                        const reviewActions = options.start?.intent === 'review' && createInvocationServices
                            ? bindReviewRunActionAdmission(options.start.intentInput) : undefined;
                        const createRunInvocationServices: CreateAgentInvocationServices | undefined = reviewActions && createInvocationServices
                            ? async input => reviewActions(await createInvocationServices(input))
                            : createInvocationServices;
                        const retainProjectLaunch = (runtime: ExecutionRunHostRuntime) => withExecutionRunHostRuntimeCleanup(runtime, async () => {
                            await Promise.all([...projectInvocations].map(invocation => invocation.disposeProjectAgentLaunch()));
                            projectInvocations.clear();
                            await options.projectLaunchContext?.disposeNativeOperation?.();
                        });
                        const savedReviewDocument = options.start?.intent === 'review'
                            ? readSavedReviewDocument(options.start.intentInput) : undefined;
                        if (savedReviewDocument !== undefined) {
                            // The finite host only decodes admitted data. The native Agent's
                            // workspace-write policy is required when opening its runtime.
                            return retainProjectLaunch(createNativeAgentExecutionRunHostRuntime({
                                runtime: nativeAgentRuntime, lease: runtimeLease, options,
                                savedReviewDocument, supportsResume: false,
                                ...(agentRetirementSignal ? { generationSignal: agentRetirementSignal } : {}),
                            }));
                        }
                        const invocationIdentity = engineEntry ?? nativeIdentity;
                        const executionRunCapabilities = readAgentExecutionRunCapabilities(
                            params.agent.richDefinition?.definition,
                        );
                        const openCapabilities = executionRunCapabilities?.open;
                        const runId = options.runId?.trim();
                        const parentToolPolicy = host?.session.getMetadataSnapshot();
                        if (parentToolPolicy?.unlistedTools === 'deny') {
                            const parentTools = new Set(parentToolPolicy.allowedTools ?? []);
                            if (options.start?.unlistedTools !== 'deny'
                                || options.start.allowedTools?.some((tool) => !parentTools.has(tool))) {
                                throw createExecutionRunCodedError('execution_run_not_allowed',
                                    'Execution Run tool policy does not match its confined parent Session');
                            }
                        }
                        const hasDetachedInteractionIdentity = options.scope === 'detached'
                            && Boolean(
                                runId
                                && options.controllerOccurrenceId?.trim()
                                && options.callId?.trim()
                                && options.sidechainId?.trim(),
                            );
                        const services = !host
                            && !hasDetachedInteractionIdentity
                            && runId
                            && createRunInvocationServices
                            && engineEntry
                            ? createRunInvocationServices({
                                pluginId: engineEntry.pluginId,
                                pluginVersion: engineEntry.pluginVersion,
                                agentId: engineEntry.agentId,
                                occurrenceId: engineEntry.occurrenceId,
                                correlationId: runId,
                                processOwner: { kind: 'run', runId },
                                ...(options.actionRequestAttributionV1 ? { actionRequestAttributionV1: options.actionRequestAttributionV1 } : {}),
                                cwd: options.cwd,
                                ...(options.isolation?.env ? { environment: options.isolation.env } : {}),
                                signal: engineEntry.retirementSignal,
                                isOccurrenceCurrent: engineEntry.isCurrent,
                            })
                            : undefined;
                        // Mark early rejection handled while preserving it for the Run that awaits services.
                        void services?.catch(() => undefined);
                        const effectiveSessionCapabilities = params.nativeAgentSessionCapabilities
                            ?? readAgentSessionCapabilities(params.agent.richDefinition?.definition);
                        const sessionOpenCapabilities = effectiveSessionCapabilities?.open;
                        const detachedSessionPrimary = options.scope === 'detached'
                            && nativeAgentRuntime.sessions !== undefined;
                        const rolePolicy = decideExecutionRunRolePolicy({
                                executionRunCapabilities,
                                workspaceWrites: options.workspaceWrites,
                                scope: options.scope,
                                hasParentSessionCustody: host !== undefined && host !== null,
                                agentExposesSessionRuntime: Boolean(nativeAgentRuntime.sessions),
                                sessionCapabilities: effectiveSessionCapabilities ?? null,
                            });
                        const adapterSelection = rolePolicy.surface;
                        if (rolePolicy.status === 'refused') {
                            throw createExecutionRunCodedError('role_policy_unenforceable', 'This Agent can’t be limited to reading files. Choose another Agent.');
                        }
                        if (adapterSelection === 'finite_agent_session') {
                            throw createExecutionRunCodedError(
                                'execution_run_protocol_unsupported',
                                detachedSessionPrimary
                                    ? `Agent runtime '${nativeIdentity.agentId}' must declare Session create, newTurn and execution-run context v1 for a background Run`
                                    : `Agent runtime '${nativeIdentity.agentId}' must declare Session create and newTurn support for an Execution Run`,
                            );
                        }
                        const transformNativeAgentRequest = async (
                            payload: Readonly<Record<string, unknown>>,
                            transformOptions: Readonly<{ signal: AbortSignal }>,
                        ): Promise<Readonly<Record<string, unknown>>> => (
                            params.daemonTurnContributionsBridge && host
                                ? await params.daemonTurnContributionsBridge.transformAgentRequest({
                                    sessionId: host.session.sessionId,
                                    payload,
                                    signal: transformOptions.signal,
                                })
                                : await transformAgentRequestThroughPluginHooks(
                                    payload,
                                    transformOptions.signal ? { signal: transformOptions.signal } : undefined,
                                )
                        );
                        // Voice and Session-scoped finite Runs reuse the parent Session's complete
                        // custody context. Detached finite Runs select the run-scoped context below;
                        // the interactive Session loop retains its richer terminal/media/resume
                        // owners while reusing the same facet builders and exhaustive composer.
                        const runScope = options.sessionOwnedRunScope ?? null;
                        let readRunMcpToolContext: NativeAgentSessionRunToolBinding['getMcpToolContext'];
                        const runPermissionScope = host && options.runId
                            ? createRunScopedExecutionPermissionHandler({
                                runId: options.runId,
                                sidechainId: options.sidechainId,
                                controllerOccurrenceId: options.controllerOccurrenceId ?? '',
                                handler: host.permissionHandler,
                                readOwnTurnWorkAuthority: options.readOwnTurnWorkAuthority,
                                toolPolicy: resolveSessionOwnedRunToolPolicy({ options, parentMetadata: parentToolPolicy, agentId: nativeIdentity.agentId }),
                                mcpToolPolicy: { permissionMode: options.permissionMode, readContext: () => readRunMcpToolContext?.() ?? null },
                                readInteractionMode: (requestKind) => {
                                    const { intent, runClass, ioMode, retentionPolicy } = options.start ?? {};
                                    if (!intent || !runClass || !ioMode || !retentionPolicy) {
                                        return 'interaction_unavailable';
                                    }
                                    return resolveExecutionRunPermissionInteractionMode({
                                        requestKind,
                                        intent,
                                        runClass,
                                        ioMode,
                                        retentionPolicy,
                                        permissionMode: options.permissionMode,
                                        parentSessionId: host.session.sessionId,
                                        interactionTargetAvailable: true,
                                        backendCapabilities: {
                                            canRespondToPermission: true,
                                            canSurfaceParentSessionPrompt: true,
                                            runtimeKind: 'native_agent_session',
                                            backendId: nativeIdentity.agentId,
                                        },
                                    });
                                },
                            })
                            : null;
                        const executionPermissionHandler = runPermissionScope?.handler ?? host?.permissionHandler;
                        const createSessionContext: NativeAgentSessionContextLeaseFactory | null = host
                            ? async ({ services: fallbackServices, signal: runtimeSignal, onInteractionUnavailable, readActiveTurnAdmissionWitness, readSessionRuntime, actionRequestAttributionV1 }) => {
                                    const sourceLifetime = new AbortController();
                                    const signal = AbortSignal.any([runtimeSignal, sourceLifetime.signal]);
                                    // Retained Runs omit Account settings; acquire the current
                                    // snapshot once with their native Session context.
                                    const accountSettings = options.accountSettings
                                        ?? (await options.resolveAccountSettingsSnapshot?.({ signal }))?.settings;
                                    signal.throwIfAborted();
                                    const sessionId = host.session.sessionId;
                                    const contributionId = runtimeLease.localAgentId;
                                    // A Session-owned Run writes into its own sidechain. The bridge's
                                    // target re-reads controller custody per write and refuses there,
                                    // so no path silently reaches the parent's main transcript.
                                    const runTranscriptSession = runScope?.projectRunTranscriptSession() ?? null;
                                    if (runTranscriptSession) shareSessionCommittedTranscriptLocalIds(runTranscriptSession, host.session);
                                    const externalSessionHostOperations = params.externalSessionHostOperations?.bindSession(sessionId) ?? null;
                                    const providerOps = readConfiguredExternalSessionProviderOps(params.executionSurfaces.externalSession);
                                    const loadBaseline = host.session.fetchCommittedTranscriptLocalIdBaseline;
                                    const sourceFollow = externalSessionHostOperations && runTranscriptSession
                                        ? createHostTerminalTranscriptFollowService({
                                            signal,
                                            ...(loadBaseline ? { loadCommittedLocalIdBaseline: (input) => loadBaseline.call(host.session, input) } : {}),
                                            followProviderSession: (request, listener) => externalSessionHostOperations.executeProviderSessionFollow({
                                                agentId: request.agentId,
                                                providerSessionId: request.providerSessionId,
                                                ...(providerOps?.resolveLinkIdentity && providerOps.readAfterTranscript ? { providerOps: {
                                                    validateSource: providerOps.validateSource,
                                                    resolveLinkIdentity: providerOps.resolveLinkIdentity,
                                                    pageTranscript: providerOps.pageTranscript,
                                                    readAfterTranscript: providerOps.readAfterTranscript,
                                                } } : {}),
                                                options: { projection: 'terminal', initialReplay: request.initialReplay,
                                                    ...(request.replay ? { replay: request.replay } : {}), signal: request.signal },
                                                listener,
                                            }),
                                            publish: createExternalSessionTerminalFollowProjector({
                                                sessionId, agentId: nativeIdentity.agentId,
                                                materializeTranscriptMedia: async request => {
                                                    if (!providerOps?.materializeTranscriptMedia) {
                                                        throw new Error('external_session_transcript_media_unavailable');
                                                    }
                                                    await providerOps.materializeTranscriptMedia(request);
                                                },
                                                observeSourceTranscript: async (input) => {
                                                    const session = readSessionRuntime();
                                                    if (!session?.observeSourceTranscript) throw new Error('external_session_terminal_source_observation_unavailable');
                                                    await session.observeSourceTranscript(input);
                                                },
                                                projectRuntimeEvent: (event, admission, source) => projectRuntimeTranscriptEvent({
                                                    session: runTranscriptSession, provider: nativeIdentity.agentId, event,
                                                    ...source,
                                                    ...(admission ? { admission } : {}),
                                                }),
                                            }),
                                        }) : null;
                                    const disposeSourceFollow = async () => {
                                        try { await sourceFollow?.releaseActiveBindings(); }
                                        finally { await externalSessionHostOperations?.retire(); }
                                    };
                                    let runToolBinding: NativeAgentSessionRunToolBinding | null = null;
                                    const sessionOwners = createNativeAgentSessionHostServiceOwners({
                                        executionRunId: runId,
                                        runtimeRegistry,
                                        identity: nativeIdentity,
                                        backend: params.backend,
                                        agent: params.agent,
                                        hostSession: {
                                            session: host.session,
                                            machineId: host.machineId,
                                            resolveAccountSettingsSnapshot: options.resolveAccountSettingsSnapshot,
                                            accountSettings,
                                            permissionHandler: executionPermissionHandler ?? host.permissionHandler,
                                            readResolvedMcpServers: () => runToolBinding?.resolvedMcpServers ?? [],
                                            resolveMcpToolNaming: async (request, options) => runToolBinding?.resolveMcpToolNaming
                                                ? await runToolBinding.resolveMcpToolNaming(request, options) : null,
                                        },
                                        sessionId,
                                        directory: options.cwd,
                                        signal,
                                        ...(params.nativeAgentRuntimeIdentity?.runtimeAuthority
                                            ? { runtimeAuthority: params.nativeAgentRuntimeIdentity.runtimeAuthority }
                                            : {}),
                                        ...(params.happyHomeDir
                                            ? { happyHomeDir: params.happyHomeDir }
                                            : {}),
                                    });
                                    let publications: ReturnType<typeof createNativeAgentSessionPublications> | null = null;
                                    try {
                                        // The parent Session's materialization owner resolves the profile;
                                        // only its Happier bridge entry is rebound to this Run occurrence.
                                        runToolBinding = runScope && host.composeRunToolBinding
                                            ? await host.composeRunToolBinding({
                                                mcpPermissionHandler: executionPermissionHandler,
                                                unlistedTools: options.start?.unlistedTools,
                                                ...(options.start?.capabilitySelection
                                                    ? { capabilitySelection: options.start.capabilitySelection }
                                                    : {}),
                                                ...(options.projectContext ? { projectContext: options.projectContext } : {}),
                                                ...(options.start?.reopeningRetainedRun ? { reopeningRetainedRun: true } : {}),
                                                runId: runScope.runId,
                                                ...(runScope.retainStartedSession ? { retainStartedSession: runScope.retainStartedSession } : {}),
                                                ...(runScope.actionInvocation ? { actionInvocation: runScope.actionInvocation } : {}),
                                                ...(runScope.requesterAccountId ? { requesterAccountId: runScope.requesterAccountId } : {}),
                                                agentId: params.agent.id,
                                                agentCatalogEntry: params.agent.catalogEntry,
                                                workDepth: runScope.workDepth,
                                                cwd: options.cwd,
                                                signal,
                                                isCurrent: () => (
                                                    runScope.readCurrentRunOccurrence(runScope.runId) !== null
                                                ),
                                                getPermissionMode: () => options.permissionMode,
                                                readActiveTurnAdmissionWitness: () => (
                                                    readActiveTurnAdmissionWitness?.() ?? null
                                                ),
                                                readCurrentRunOccurrence: runScope.readCurrentRunOccurrence,
                                            })
                                            : null;
                                        readRunMcpToolContext = runToolBinding?.getMcpToolContext;
                                        const runMcpServers = runToolBinding?.mcpServers
                                            ? await resolveAgentSessionMcpLaunchConfigs(runToolBinding.mcpServers, options.start ?? {}, signal,
                                                runToolBinding.resolveMcpToolNaming)
                                            : undefined;
                                        if (runToolBinding) {
                                            runScope?.publishSupportedSessionReadActions(
                                                runToolBinding.supportedSessionReadActions,
                                                runtimeSignal,
                                            );
                                            if (runToolBinding.inheritedProject) runScope?.retainInheritedProject(runToolBinding.inheritedProject);
                                        }
                                        publications = createNativeAgentSessionPublications({
                                            agentId: nativeIdentity.agentId,
                                            session: null,
                                            signal,
                                            isCurrent: nativeIdentity.isCurrent,
                                            supportsInFlightSteer: effectiveSessionCapabilities?.delivery.includes('steer') === true,
                                        });
                                        const sourceCustody = nativeIdentity.sourceCustody;
                                        const nativeSessionServiceParams = {
                                            permissionHandler: executionPermissionHandler,
                                            ...(onInteractionUnavailable ? { onUnavailable: onInteractionUnavailable } : {}),
                                            pluginId: nativeIdentity.pluginId,
                                            contributionId,
                                            runtimeId: `agent-session-projection:${options.runId ?? sessionId}`,
                                            sessionId,
                                            ...(runPermissionScope && options.sidechainId ? { runSidechainId: options.sidechainId } : {}),
                                            occurrenceId: nativeIdentity.occurrenceId,
                                            ...(sourceCustody ? { sourceCustody } : {}),
                                            isCurrent: nativeIdentity.isCurrent,
                                            signal,
                                            readPermissionMode: () => options.permissionMode,
                                            readActiveTurnAdmissionWitness,
                                        };
                                        const currentSession = createNativeAgentCurrentSessionUiServices(nativeSessionServiceParams);
                                        const operationServices = runId && createRunInvocationServices
                                            ? await createRunInvocationServices({
                                                pluginId: invocationIdentity.pluginId,
                                                pluginVersion: invocationIdentity.pluginVersion,
                                                agentId: invocationIdentity.agentId,
                                                occurrenceId: invocationIdentity.occurrenceId,
                                                correlationId: runId,
                                                processOwner: { kind: 'run', runId, sessionId },
                                                cwd: options.cwd,
                                                ...(options.isolation?.env ? { environment: options.isolation.env } : {}),
                                                signal,
                                                session: { id: sessionId, current: currentSession },
                                                readActiveTurnAdmissionWitness,
                                                ...(!readActiveTurnAdmissionWitness && actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
                                                isOccurrenceCurrent: invocationIdentity.isCurrent,
                                            })
                                            : fallbackServices;
                                        const credentials = await host.readOwnerAccountCredentials?.();
                                        signal.throwIfAborted();
                                        const invocationServices = bindNativeAgentSessionServices(operationServices, createNativeAgentSessionServices({
                                            ...nativeSessionServiceParams,
                                            ...(credentials ? { credentials } : {}),
                                            ...(host.readOwnerAccountCredentials ? { readCredentials: host.readOwnerAccountCredentials } : {}),
                                            currentSessionUi: currentSession,
                                            ...(runPermissionScope ? {
                                                deliverToolAnswer: ({ requestId, ...answer }) => host.session.deliverRunToolAnswer?.({
                                                    ...answer, requestId: runPermissionScope.scopeRequestId(requestId),
                                                }) ?? Promise.resolve({ status: 'rejected', code: 'session_input_target_unavailable' }),
                                            } : {}),
                                        }));
                                        const nativeHome = await resolveNativeAgentSessionNativeHomeService({
                                            agent: params.agent,
                                            sourceEnvironment: options.isolation?.env ?? {},
                                        });
                                        const nativeLaunch = issueAgentNativeLaunchQualifierForHost(invocationServices.exec);
                                        const publisher = host.session.hasOwnerMetadataAuthority?.()
                                            ? host.session.publishRunHelperActivity?.bind(host.session)
                                            : undefined;
                                        const observer = runId && publisher
                                            ? readPluginSessionsSubagentObservation(invocationServices.sessions)
                                            : undefined;
                                        const subagents = runId && publisher && observer ? createExecutionRunHelperObserver({
                                            runId, backendId: nativeIdentity.agentId, observer, publish: publisher,
                                            isCurrent: () => !signal.aborted && nativeIdentity.isCurrent(),
                                        }) : undefined;
                                        const sessionServices = Object.freeze({ ...createNativeAgentSessionHostServices({
                                            owners: sessionOwners,
                                            ...(options.start?.intent === 'voice_agent' ? { acceptInlineVoiceImages: true } : {}),
                                            ...(runScope?.actionInvocation ? { actionInvocation: runScope.actionInvocation } : {}),
                                            get agentEnvironment() { return runToolBinding?.agentEnvironment; },
                                            agentId: nativeIdentity.agentId,
                                            sessionId,
                                            directory: options.cwd,
                                            signal,
                                            isCurrent: nativeIdentity.isCurrent,
                                            // A Session-owned Run publishes provider transcript facts into
                                            // its own sidechain through the bridge's projection owner.
                                            session: runTranscriptSession ?? host.session,
                                            followSource: async (request) => {
                                                signal.throwIfAborted();
                                                if (!sourceFollow) throw new HostTerminalTranscriptFollowAdmissionError('plugin_external_follow_unavailable', 'bind', false);
                                                const result = await sourceFollow.bindProviderSession({
                                                    agentId: nativeIdentity.agentId, providerSessionId: request.providerSessionId,
                                                    replay: request.replay, runtimeOwnsLiveToolEvents: request.runtimeOwnsLiveToolEvents, signal,
                                                });
                                                if (result.status === 'unavailable') throw new HostTerminalTranscriptFollowAdmissionError(result.code, 'bind', result.retryable);
                                                let active = true;
                                                void result.binding.failure.then(error => {
                                                    if (!active) return;
                                                    logger.warn('[NativeAgentRun] source transcript follow failed', { error });
                                                });
                                                return { failure: result.binding.failure, dispose: async () => { active = false; await result.binding.dispose(); } };
                                            },
                                            publications: publications.services,
                                            ...(subagents ? { subagents } : {}),
                                            readToolExecutionCapability: () => (
                                                nativeAgentRuntime.toolExecution?.capability ?? null
                                            ),
                                            accountSettings,
                                            readCodingPromptBehavior: () => host.readCodingPromptBehavior?.() ?? null,
                                            sessionMachineId: host.machineId,
                                            ...(sessionOwners.terminalHost
                                                ? { terminalHost: sessionOwners.terminalHost }
                                                : {}),
                                            ...(nativeHome ? { nativeHome } : {}),
                                            toolsDelivery: resolveAgentToolsDelivery(nativeIdentity.agentId, params.agent.catalogEntry ?? null),
                                        }), nativeLaunch });
                                        const ui = createPluginInvocationPresentation({
                                            currentSession,
                                            signal,
                                            isOccurrenceCurrent: nativeIdentity.isCurrent,
                                        });
                                        const protocols = createPublicAcpRuntimeProtocols({
                                            onSessionOpening: () => options.onToolNormalizationSource?.({
                                                protocol: 'acp', agent: { pluginId: runtimeLease.pluginId, localId: contributionId },
                                            }),
                                            pluginId: nativeIdentity.pluginId,
                                            agentId: nativeIdentity.agentId,
                                            signal,
                                            isCurrent: nativeIdentity.isCurrent,
                                            services: invocationServices,
                                            executionRunId: runId,
                                            workflowTriggerAsk: options.workflowTriggerAsk,
                                            sendAgentSessionMediaCommitted: runTranscriptSession?.sendAgentSessionMediaCommitted,
                                            resolveMemberTranscriptFilesystem: readRunnerDaemonMemberTranscriptFilesystem(operationServices),
                                            nativeLaunch,
                                            interactions: currentSession.interactions,
                                            models: publications.services.models,
                                            modes: publications.services.modes,
                                            transformAgentRequest: transformNativeAgentRequest,
                                            ...(options.scope === 'session_owned'
                                                ? { attachedRunPermissionMode: options.permissionMode } : {}),
                                            ...(params.resolveNativeAgentAcpHostLaunch
                                                ? { resolveHostLaunch: params.resolveNativeAgentAcpHostLaunch } : {}),
                                            readOnlyPermissionModeConfigOptionId,
                                            ...(params.nativeAgentAcpRuntimeDefinition
                                                ? { runtimeDefinition: params.nativeAgentAcpRuntimeDefinition }
                                                : {}),
                                            ...(params.nativeAgentSessionConfigurationDefaults
                                                ? { configurationDefaults: params.nativeAgentSessionConfigurationDefaults }
                                                : {}),
                                        });
                                        const context = composeNativeAgentSessionRuntimeContext({
                                            identity: nativeIdentity,
                                            contributionId,
                                            invokedAtMs: Date.now(),
                                            sessionId,
                                            signal,
                                            services: invocationServices,
                                            ...(options.connectedServiceRuntimeAuthRefresh
                                                ? { refreshRuntimeAuthViaDaemon: options.connectedServiceRuntimeAuthRefresh }
                                                : {}),
                                            sessionServices,
                                            ui,
                                            protocols,
                                            workState: createRunScopedWorkStateService(signal),
                                        });
                                        const disposeRunToolBinding = runToolBinding?.dispose ?? null;
                                        const enqueueSessionEventCommitted = runToolBinding?.skills
                                            ? host.session.enqueueSessionEventCommitted?.bind(host.session) : undefined;
                                        return Object.freeze({
                                            context,
                                            publications,
                                            ...(nativeHome ? {
                                                resolveNativeHome: (environment: AgentLaunchEnvironment) =>
                                                    resolveNativeAgentSessionNativeHomeService({
                                                        agent: params.agent,
                                                        sourceEnvironment: environment.values,
                                                    }),
                                            } : {}),
                                            get agentEnvironment() { return runToolBinding?.agentEnvironment; },
                                            get sessionMcpContext() { return runToolBinding?.sessionMcpContext; },
                                            ...(host.session.publishUsageObservation ? {
                                                usagePublisher: Object.freeze({
                                                    provider: nativeIdentity.agentId,
                                                    resolveAccountingWitness: createNativeAgentUsageAccountingWitnessResolver({
                                                        token: credentials?.token, agent: params.agent.identity, machineId: host.machineId,
                                                        readServerId: () => host.session.getServerBinding?.().serverId,
                                                        signal, isCurrent: nativeIdentity.isCurrent,
                                                    }),
                                                    publish: (input: Parameters<NonNullable<
                                                        typeof host.session.publishUsageObservation
                                                    >>[0]) => host.session.publishUsageObservation!(input),
                                                }),
                                            } : {}),
                                            ...(runMcpServers
                                                ? { mcpServers: runMcpServers }
                                                : {}),
                                            ...(runToolBinding?.mcpToolPolicy ? { mcpToolPolicy: runToolBinding.mcpToolPolicy } : {}),
                                            ...(runToolBinding?.mcpServersStrictMode !== undefined ? { mcpServersStrictMode: runToolBinding.mcpServersStrictMode } : {}),
                                            ...(runToolBinding?.skills ? { skills: runToolBinding.skills } : {}),
                                            ...(runToolBinding?.observeSkillUse ? { observeSkillUse: runToolBinding.observeSkillUse } : {}),
                                            ...(enqueueSessionEventCommitted ? {
                                                capabilityNoticeSession: { enqueueSessionEventCommitted },
                                            } : {}),
                                            ...(runToolBinding?.skillIndex ? { skillIndex: runToolBinding.skillIndex } : {}),
                                            async dispose() {
                                                // Only this Run's binding; the parent Session bridge and
                                                // sibling Run bindings keep their own leases.
                                                try {
                                                    await disposeRunToolBinding?.();
                                                } finally {
                                                    publications?.dispose();
                                                    try {
                                                        try { await disposeSourceFollow(); }
                                                        finally { await sessionOwners.dispose(); }
                                                    } finally {
                                                        await runPermissionScope?.dispose('Execution run disposed');
                                                    }
                                                }
                                            },
                                        });
                                    } catch (error) {
                                        for (const dispose of [
                                            () => runToolBinding?.dispose(),
                                            () => publications?.dispose(),
                                            disposeSourceFollow,
                                            () => sessionOwners.dispose(),
                                            () => runPermissionScope?.dispose('Execution run context failed'),
                                        ]) {
                                            try {
                                                await dispose();
                                            } catch (cleanupError) {
                                                logger.warn('[NativeAgentRun] context cleanup failed', { error: cleanupError });
                                            }
                                        }
                                        throw error;
                                    }
                                }
                            : null;
                        if (createSessionContext && runPermissionScope) {
                            Object.assign(createSessionContext, {
                                async abortPendingPermissionRequests(reason: string) {
                                    await runPermissionScope.dispose(reason);
                                },
                                onTurnTerminal: runPermissionScope.settleTurnPermissions,
                                readRefusedTool: runPermissionScope.readRefusedTool,
                            });
                        }
                        const detachedContextLeaseFactory = hasDetachedInteractionIdentity
                            ? createNativeAgentExecutionRunContextLeaseFactory({
                                lease: runtimeLease,
                                backendTarget: options.backendTarget,
                                onToolNormalizationSource: options.onToolNormalizationSource,
                                runId: options.runId!,
                                controllerOccurrenceId: options.controllerOccurrenceId!,
                                callId: options.callId!,
                                sidechainId: options.sidechainId!,
                                runtimeRegistry,
                                ...(params.nativeAgentRuntimeIdentity?.runtimeAuthority
                                    ? { runtimeAuthority: params.nativeAgentRuntimeIdentity.runtimeAuthority }
                                    : {}),
                                directory: options.cwd,
                                machineId: options.machineId ?? '',
                                accountSettings: options.accountSettings ?? null,
                                resolveAccountSettingsSnapshot: options.resolveAccountSettingsSnapshot,
                                agent: params.agent,
                                sourceEnvironment: options.isolation?.env ?? {},
                                unsetEnvironmentKeys: options.isolation?.unsetEnvKeys,
                                ...(options.connectedServiceRuntimeAuthRefresh ? { refreshRuntimeAuthViaDaemon: options.connectedServiceRuntimeAuthRefresh } : {}),
                                readApprovalProfileSelection: options.readApprovalProfileSelection,
                                readOwnTurnWorkAuthority: options.readOwnTurnWorkAuthority,
                                permissionMode: options.permissionMode,
                                workspaceWrites: options.workspaceWrites,
                                workflowTriggerAsk: options.workflowTriggerAsk,
                                start: options.start ?? {},
                                ...(options.reviewVerification ? { reviewVerification: options.reviewVerification } : {}),
                                ...(options.getPermissionRequestStore
                                    ? { getPermissionRequestStore: options.getPermissionRequestStore }
                                    : {}),
                                ...(options.causalPermissionAuthority
                                    ? { causalPermissionAuthority: options.causalPermissionAuthority }
                                    : {}),
                                ...(options.start?.capabilitySelection
                                    ? { capabilitySelection: options.start.capabilitySelection }
                                    : {}),
                                ...(options.projectContext ? { projectContext: options.projectContext } : {}),
                                ...(params.happyHomeDir ? { happyHomeDir: params.happyHomeDir } : {}),
                                transformAgentRequest: transformNativeAgentRequest,
                                ...(params.resolveNativeAgentAcpHostLaunch
                                    ? { resolveAcpHostLaunch: params.resolveNativeAgentAcpHostLaunch }
                                    : {}),
                                readOnlyPermissionModeConfigOptionId,
                                ...(params.nativeAgentAcpRuntimeDefinition
                                    ? { acpRuntimeDefinition: params.nativeAgentAcpRuntimeDefinition }
                                    : {}),
                                ...(createRunInvocationServices
                                    ? {
                                        createInvocationServices: async ({
                                            currentSession,
                                            actionTarget,
                                            signal,
                                            readActiveTurnAdmissionWitness,
                                            actionRequestAttributionV1,
                                        }) => await createRunInvocationServices({
                                            pluginId: invocationIdentity.pluginId,
                                            pluginVersion: invocationIdentity.pluginVersion,
                                            agentId: invocationIdentity.agentId,
                                            occurrenceId: invocationIdentity.occurrenceId,
                                            correlationId: options.runId!,
                                            processOwner: { kind: 'run', runId: options.runId! },
                                            actionTarget,
                                            cwd: options.cwd,
                                            ...(options.isolation?.env
                                                ? { environment: options.isolation.env }
                                                : {}),
                                            signal,
                                            currentSession,
                                            ...(readActiveTurnAdmissionWitness
                                                ? { readActiveTurnAdmissionWitness }
                                                : {}),
                                            ...(!readActiveTurnAdmissionWitness && actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
                                            isOccurrenceCurrent: invocationIdentity.isCurrent,
                                        }),
                                    }
                                    : {}),
                            })
                            : null;
                        const effectiveCreateSessionContext = createSessionContext;
                        if (options.start?.intent === 'voice_agent' && (!host || detachedSessionPrimary || adapterSelection !== 'retained_agent_session')) {
                            // Voice's intent policy already fixes long-lived/resumable/streaming, so a
                            // missing custody or capability here is a loud composition defect rather
                            // than a run that should quietly degrade to a finite adapter.
                            throw new Error(
                                    !effectiveCreateSessionContext
                                    ? 'Voice Agent Session interaction requires parent Session host custody'
                                    : 'Voice Agent Session interaction requires declared Session capabilities',
                            );
                        }
                        const readMaxInputUnicodeCharacters = () => readAgentRuntimeMaxInputUnicodeCharacters({
                            agentId: params.agent.id,
                            catalogEntry: params.agent.catalogEntry ?? null,
                            accountSettings: options.accountSettings,
                            runtimeDescriptorV1: options.runtimeDescriptorV1 ?? params.startupRuntimeDescriptorV1,
                        });
                        if (adapterSelection === 'retained_agent_session' && options.scope === 'session_owned') {
                            if (!effectiveCreateSessionContext) {
                                throw new Error(
                                    'Retained Agent Session interaction requires parent Session host custody',
                                );
                            }
                            if (!effectiveSessionCapabilities) {
                                throw new Error(
                                    'Retained Agent Session interaction requires declared Session capabilities',
                                );
                            }
                            return retainProjectLaunch(createNativeAgentSessionInteractionHostRuntime({
                                readMaxInputUnicodeCharacters,
                                runtime: nativeAgentRuntime,
                                lease: runtimeLease,
                                options,
                                sessionCapabilities: effectiveSessionCapabilities,
                                ...(agentRetirementSignal ? { generationSignal: agentRetirementSignal } : {}),
                                ...(services ? { services } : {}),
                                createSessionContext: effectiveCreateSessionContext,
                            }));
                        }
                        // The admission above proves that this Session-primary Agent
                        // declared the Run overload on its single opener.
                        const sessions = nativeAgentRuntime.sessions;
                        const openRun = detachedSessionPrimary && sessions
                            ? (sessions.open as AgentConversationOpener).bind(sessions) : undefined;
                        const executionRunRuntime = createNativeAgentExecutionRunHostRuntime({
                            readMaxInputUnicodeCharacters,
                            runtime: nativeAgentRuntime,
                            ...(openRun ? {
                                openRun, retainedSessionCapabilities: effectiveSessionCapabilities ?? undefined,
                            } : {}),
                            lease: runtimeLease,
                            options,
                            supportsResume: (detachedSessionPrimary ? sessionOpenCapabilities : openCapabilities)?.includes('resume') === true,
                            ...(agentRetirementSignal ? { generationSignal: agentRetirementSignal } : {}),
                            ...(services ? { services } : {}),
                            ...(detachedContextLeaseFactory
                                ? { createExecutionRunContext: detachedContextLeaseFactory }
                                : {}),
                            ...(effectiveCreateSessionContext ? { createSessionContext: effectiveCreateSessionContext } : {}),
                            ...(effectiveCreateSessionContext?.abortPendingPermissionRequests
                                ? { abortPendingPermissionRequests: effectiveCreateSessionContext.abortPendingPermissionRequests }
                                : {}),
                            ...(detachedContextLeaseFactory?.respondToPermissionRequest
                                ? { respondToPermissionRequest: detachedContextLeaseFactory.respondToPermissionRequest }
                                : {}),
                            ...(detachedContextLeaseFactory?.abortPendingPermissionRequests
                                ? { abortPendingPermissionRequests: detachedContextLeaseFactory.abortPendingPermissionRequests }
                                : {}),
                            ...(detachedContextLeaseFactory?.resolveStructuredInputForDispatch
                                ? { resolveStructuredInputForDispatch: detachedContextLeaseFactory.resolveStructuredInputForDispatch }
                                : {}),
                        });
                        return retainProjectLaunch(executionRunRuntime);
                    },
                });
                return { runtimeCore: withAgentEphemeralRunIsolation(runtimeCore, nativeAgentRuntime) };
            }
        }

        return null;
    }
    return null;
}
