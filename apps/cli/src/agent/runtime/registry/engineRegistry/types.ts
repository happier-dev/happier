import type { PluginDaemonConnectionStateSource } from '../pluginConnectionStateSource';
import type { HostProviderCliAttachRequest } from '@/session/attach/providerCliAttach';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { RetainedAgentRuntimePreparation } from '@/plugins/runtime/runner/loadRetainedAgentRuntimeLeaf';
import type { AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type {
    AgentSessionOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExternalSessionHostOperationPort } from '@/session/external/hostOperationOwner';
import type {
    ExternalSessionExecutionSurface,
    ExternalSessionProviderOps,
} from '@/session/external/providerOps';
import type {
    AgentSessionRealtimeVoiceAuthority,
} from '@/agent/runtime/session/realtime/registerAgentSessionRealtimeVoiceRpc';
import type {
    PluginRuntimeAuthoritySnapshotV1,
} from '@/plugins/runtime/lifecycle/activation/runtimeAuthority';
import type {
    CreateAgentInvocationServices,
} from '@/plugins/runtime/invocation/services/types';
import type {
    NativeAgentNewTurnAdmissionWitness,
    NativeAgentNewTurnAdmissionOptions,
} from './nativeAgentSession';
import type {
    DaemonAgentRuntimeTurnContributionsBridge,
} from '@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge';
import type {
    SessionModelTransitionProviderTargetAuthorizer,
} from '@/providers/sessions/authorizeSessionModelTransitionTarget';
import type {
    RunnerManagedServiceEndpointReadPort,
} from '@/agent/runtime/session/process/managedServiceEndpointReadProtocol';
import type {
    RunnerManagedServicesCustodyPortV1,
} from '@/agent/runtime/session/process/runnerManagedServicesCustody';
import type {
    PluginSourceCustodyV1,
    SessionEnvOverlayV1,
} from '@happier-dev/protocol';
import type {
    ProviderBindingLaunchHandoffV1,
} from '@/plugins/runtime/providerBindings/handoff';
import type {
    ResolvedAgentContribution,
} from '@/plugins/projection/registry/types';

export type ExternalSessionHostOperationPortFactory = Readonly<{
    bindSession(sessionId: string): ExternalSessionHostOperationPort;
}>;

export type RunnerAgentExternalSessionProviderOps = Required<Pick<
    ExternalSessionProviderOps,
    | 'validateSource'
    | 'listCandidates'
    | 'resolveLinkIdentity'
    | 'canonicalizeLinkedSession'
    | 'pageTranscript'
    | 'readAfterTranscript'
>>;

export type RunnerAgentSessionRuntimeSource = Readonly<{
    /** Host SCM over the existing daemon invocation channel, not plugin Exec. */
    scmCommandRunner?: import('@/scm/runtime').ScmCommandRunner;
    /** One repository checkpoint phase as one operation on the same daemon invocation channel. */
    scmCheckpointPhaseRunner?: import('@/scm/checkpoints/repositoryCheckpointPhaseWire').RepositoryCheckpointPhaseRunner;
    /** Captured launch choice; grants no Agent/session authority. */
    startupRuntimeDescriptorV1?: AgentSessionOpenRequest['runtimeDescriptorV1'];
    /** Captured placement owner; does not admit a retained terminal. */
    startupTerminalHostOwner?: 'startup' | 'runtime';
    /** Captured daemon decision; the terminal owner still checks exact identity. */
    startupRetainedTerminalRecovery?: import('@/agent/runtime/session/process/agentRuntimeRunnerProtocol').AgentRuntimeRunnerBootstrapLaunchV1['retainedTerminalRecovery'];
    /** Daemon-admitted Account ACP definition facts; its launch material is read from the daemon at Open. */
    startupConfiguredAcp?: import('@/agent/acp/catalog/configured/admittedConfiguredAcpLaunch').ConfiguredAcpLaunchFactsV1;
    /** Exact Agent contribution used to construct this Session. */
    agentContribution: ResolvedAgentContribution;
    identity: Readonly<{
        pluginId: string;
        pluginVersion: string;
        /** Host routing id; qualified for installed Agents. */
        agentId: string;
        backendId: string;
        occurrenceId: string;
        sourceCustody: PluginSourceCustodyV1;
        immutableGenerationId?: string | null;
        runtimeAuthority?: PluginRuntimeAuthoritySnapshotV1;
        isCurrent(): boolean;
    }>;
    /**
     * Completes the runner's exact session-scoped daemon authority claim after
     * the host has created the canonical Happier session and before any Agent
     * factory or invocation service can be reached.
     */
    prepareForSession?(params: Readonly<{
        sessionId: string;
        signal: AbortSignal;
    }>): Promise<void>;
    prepareProviderBindingReplacement?(params: Readonly<{
        selection: import('../../session/process/agentRuntimeDaemonPluginServicesProtocol').RunnerDaemonProviderTransitionSelection;
        requesterProviderConnection?: import('../../session/process/agentRuntimeDaemonPluginServicesProtocol').RunnerDaemonRequesterProviderConnection;
        signal: AbortSignal;
    }>): Promise<Readonly<{
        handoff: ProviderBindingLaunchHandoffV1;
        ordinaryNativeHome?: string;
        environmentOverlay: SessionEnvOverlayV1;
        additionalRedactionValues: readonly string[];
        cleanup: () => Promise<void>;
    }>>;
    prepareManagedProviderBinding?(params: Readonly<{
        sessionId: string;
        cwd: string;
        environment: Readonly<Record<string, string>>;
        signal: AbortSignal;
        session: Readonly<{
            id: string;
            current: import('@/agent/runtime/state/currentSessionUiTypes')
                .HostCurrentSessionUiServices;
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
    managedProviderRunServices?: import('@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient').RunnerManagedProviderRunServices;
    prepareTeamCredentialProviderBinding?(params: Readonly<{
        sessionId: string;
        resourceId: string;
        expectedResourceRevision: number;
        agentTargetKey: string;
        modelId: string;
        consumer?: import('@happier-dev/protocol').ProviderBrokerRuntimeConsumerV1;
        /** An Execution Run's own share and route; absent when it inherits the Session binding. */
        executionRunSelection?: Readonly<{
            teamId: import('@happier-dev/protocol/teams/credentials/resourceRefV1').TeamCredentialResourceRefV1['teamId'];
            deliveryMode: import('@happier-dev/protocol/teams').TeamCredentialRouteV1;
        }>;
        /** The Agent an Execution Run consumer runs; absent for the Session's own open. */
        executionRunAgentId?: string;
        signal: AbortSignal;
    }>): Promise<Readonly<{
        providerBinding: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionProviderBinding;
        environmentOverlay: SessionEnvOverlayV1;
        additionalRedactionValues: readonly string[];
        cleanup?: () => void | Promise<void>;
    }>>;
    createRuntime(params: Readonly<{
        signal: AbortSignal;
        onFactoryInvoked?: (preparation?: RetainedAgentRuntimePreparation) => void;
    }>): Promise<AgentRuntime>;
    createInvocationServices: CreateAgentInvocationServices;
    authorizeNewTurn: (
        witness: NativeAgentNewTurnAdmissionWitness,
        options: NativeAgentNewTurnAdmissionOptions,
    ) => Promise<Readonly<{ status: 'admitted' }>>;
    /** Settles what `authorizeNewTurn` prepared for this turn alone. */
    endTurn?(turnId: string): Promise<void>;
    /** The Agent started a turn itself: its Git names the Session's own person, or nobody for somebody else's work, until `endTurn`. */
    nameSelfStartedTurn?(turnId: string, whose: 'own' | 'nobody'): Promise<void>;
    prepareRuntimeFactory?(): Promise<void>;
    retire?(): Promise<void>;
    attestSessionOpen?(params: Readonly<{
        phase: 'prepare' | 'commit' | 'refused';
        failure?: import('@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol')
            .AgentRuntimeDaemonServiceSessionOpenAttestationV1['failure'];
        request: AgentSessionOpenRequest;
        providerSessionId: string | null;
        openedRuntimeDescriptor?: NonNullable<AgentSessionOpenRequest['runtimeDescriptorV1']>;
        awaitProviderSessionIdPersistence?: true;
        replacesProviderSessionId?: string;
        nativeExternalTranscriptSource?: import('@happier-dev/protocol/sessions/external/sourceCatalog').ExternalSessionsSource;
        ownerRuntimeFacts?: import('@/agent/runtime/identity/metadata/ownerRuntimeFacts').SessionOwnerRuntimeFacts;
        signal: AbortSignal;
    }>): Promise<import('@/agent/runtime/identity/metadata/ownerRuntimeFacts').SessionOwnerRuntimeFactsReceipt | void>;
    daemonTurnContributionsBridge?:
        DaemonAgentRuntimeTurnContributionsBridge;
    daemonModelTransitionAuthorizer?:
        SessionModelTransitionProviderTargetAuthorizer;
    externalSessionHostOperations?: ExternalSessionHostOperationPortFactory | null;
    /**
     * External Sessions authority of the exact immutable generation that
     * admitted this Session. The retained Session's private composition —
     * source validation, link identity, transcript paging and follow-target
     * resolution — resolves through this generation only. The current-global
     * author service keeps its own separate current-H owner, so a G→H plugin
     * replacement can never hand a G Session an H-derived source or link
     * identity, and never rejects a source G still understands.
     */
    retainedExternalSessionProviderOps?:
        ExternalSessionExecutionSurface | null;
    managedServiceEndpointReadPort?:
        RunnerManagedServiceEndpointReadPort | null;
    resolveProviderCliAttachManagedServiceAccess?: NonNullable<HostProviderCliAttachRequest['resolveManagedServiceAccess']>;
    managedServicesCustodyPort?:
        RunnerManagedServicesCustodyPortV1 | null;
    agentSessionRealtimeVoiceAuthority?: AgentSessionRealtimeVoiceAuthority | null;
}>;

export type ResolveEngineRegistryParams = Readonly<{
    agentTarget?: import('@happier-dev/protocol/agents/executionTargetV1').AgentExecutionTargetV1;
    startupRuntimeDescriptorV1?: AgentSessionOpenRequest['runtimeDescriptorV1'];
    savedSecretOperationContext?: import('@/settings/secrets/hydrateSavedSecretCatalog').SavedSecretOperationContextV1;
    /** The custom Agent a person sent with their start. The installed Account doesn't have it; only the daemon reads it. */
    suppliedAcpDefinition?: import('./accountConfiguredAcp').SessionSuppliedAcpDefinition;
    happyHomeDir?: string;
    backendId?: string;
    contributes?: ResolvedContributionRegistry;
    connectionStateSource?: PluginDaemonConnectionStateSource | null;
    runtimeRegistry?: ResolvedExecutablePluginRuntimeRegistry | null;
    /** Private runner invariant: a daemon-admitted session must use its exact runner-local runtime source. */
    requireRunnerAgentSessionRuntimeSource?: boolean;
    /** Private admitted source. It constructs one real Agent runtime in this runner and is not a daemon proxy. */
    runnerAgentSessionRuntimeSource?: RunnerAgentSessionRuntimeSource | null;
    /** Additional exact sources retained by the same execution-run snapshot. */
    runnerAgentSessionRuntimeSources?: readonly RunnerAgentSessionRuntimeSource[];
    /**
     * Exact host-owned Team credential preparation for a direct, already
     * generation-pinned plugin runtime. Standalone scoped hosts use this
     * without manufacturing a daemon runner source.
     */
    prepareTeamCredentialProviderBinding?: NonNullable<
        RunnerAgentSessionRuntimeSource['prepareTeamCredentialProviderBinding']
    >;
}>;
