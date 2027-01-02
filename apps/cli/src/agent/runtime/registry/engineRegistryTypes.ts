import { type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { ExecutionRunBackendStartContext } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import type { ExecutionRunBackendIsolation } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import type {
    AnyTerminalRuntimeOps,
} from '@/agent/catalog/types';
import type { ExternalSessionExecutionSurface } from '@/session/external/providerOps';
import type { HostProviderCliAttachSurface } from '@/session/attach/providerCliAttach';
import type { AttachSurfaceV1, ForkSurfaceV1, HandoffSurfaceV1 } from '@happier-dev/agents';
import type { PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { AccountSettings, AcpConfigOptionOverridesV1, BackendTargetRefV2Input, CodingPromptBehaviorV1, HostSemanticEventV1, PortableRuntimeDescriptorV1, ProviderErrorV1, SessionEnvOverlayV1, SessionInputCausalPermissionAuthorityV1, SessionRunPromptReadActionIdV1, TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import type {
    AgentSessionConfigurationSnapshot,
    AgentSessionOpenRequest,
    AgentSessionProviderBinding,
    AgentSessionRuntimeFactory,
    AgentSessionRuntimeEvent,
    AgentLaunchEnvironment,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ScopedSettingsService } from '@happier-dev/plugin-sdk/settings';
import type { AgentInvocationTurnAdmissionWitness } from '@/plugins/runtime/invocation/services/types';
import type { ExecutionRunOccurrenceWitnessV1 } from '@/agent/runtime/bridges/executionRun/runOccurrenceWitness';
import type {
    ResolvedAgentRuntimeContribution,
    ResolvedContributionProvenance,
    ResolvedContributionRegistry,
    ResolvedAgentContribution,
} from '@/plugins/projection/registry/types';
import type { EngineAdapter, RuntimeCore } from '@happier-dev/agents';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import type { ExecutionRunRetainedInteractionScope } from '@/agent/runtime/bridges/executionRun/retainedInteractionEligibility';
import type { ExecutionRunPermissionRequestStoreProvider } from '@/agent/runtime/bridges/executionRun/executionRunPermissionResponseTarget';
import type { HostSessionRuntimePlan } from '@/agent/runtime/session/loop/plan';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import type { SessionFollowPreparedContext } from '@/agent/runtime/session/follow/sessionFollowContextReconciler';
import type { ComposerAttachmentDispatchResolver } from '@/agent/runtime/runPermissionModePromptLoop';
import type { StructuredInputCatalogReaders, StructuredInputComposerReferenceResolver } from '@/agent/runtime/turns/resolveStructuredInputProviderContext';
import type { RuntimeAuthRefreshViaDaemon } from '@/plugins/runtime/context/runtimeAuthRefresh';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { SessionMcpLocalContext } from '@/mcp/runtime/sessionMcpLocalTransport';

/**
 * The exact Session-owned Execution Run a tool profile is being composed for.
 *
 * The parent Session stays the resource scope and keeps its configured server
 * profile; permission mode, working location, runtime lifetime and turn
 * authority come from this Run. `readCurrentRunOccurrence` projects the bridge's
 * canonical controller entry and is deliberately read per tool call, so
 * a resumed or replaced controller occurrence stops supplying authority without
 * rebuilding the profile.
 */
export type NativeAgentSessionRunToolBindingRequest = Readonly<{
    /** False when the started Session's result goes to its manager and not back to this Run. */
    retainStartedSession?: (started: Readonly<{ sessionId: string; initialInputLocalId?: string }>,
        witness: AgentInvocationTurnAdmissionWitness) => Promise<boolean>;
    actionInvocation?: import('@happier-dev/protocol/sessions/creation/externalActionRequesterInvocationBaseV1').ExternalActionRequesterInvocationBaseV1;
    mcpPermissionHandler?: Pick<ProviderEnforcedPermissionHandler, 'handleToolCall'>;
    /** Account of the person whose admitted start created this Run; absent when the Run has no recorded requester. */
    requesterAccountId?: string;
    unlistedTools?: import('@happier-dev/protocol/runtime/agentSessionV1').AgentSessionConfigurationSnapshotV1['unlistedTools'];
    reopeningRetainedRun?: ExecutionRunBackendStartContext['reopeningRetainedRun'];
    /** Exact selection admitted for this child Run, never inferred from the parent Session. */
    capabilitySelection?: NonNullable<ExecutionRunBackendStartContext>['capabilitySelection'];
    /** Exact admitted Project association; resource preparation must not infer it from cwd. */
    projectContext?: import('@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1').ProjectSessionDefaultsContextSelectionV1;
    runId: string;
    /** The child Run's Agent, independently of the parent's Agent. */
    agentId: string;
    /** Same admitted native occurrence; never the ambient catalog singleton. */
    agentCatalogEntry: EngineResolutionAgent['catalogEntry'];
    /** Absolute depth frozen by the Run manager's host admission. */
    workDepth: number;
    cwd: string;
    /** This Run's runtime lifetime, not the parent Session's. */
    signal: AbortSignal;
    isCurrent: () => boolean;
    getPermissionMode: () => string;
    readActiveTurnAdmissionWitness: () => AgentInvocationTurnAdmissionWitness | null;
    readCurrentRunOccurrence: (runId: string) => ExecutionRunOccurrenceWitnessV1 | null;
}>;

export type NativeAgentSessionRunToolBinding = Readonly<{
    /** Host-private live transport output; never part of Agent configuration. */
    sessionMcpContext?: SessionMcpLocalContext;
    agentEnvironment?: Readonly<Record<string, string>>;
    resolvedMcpServers?: readonly import('@/mcp/runtimeTypes').ResolvedSessionMcpServer[];
    mcpServers?: AgentSessionOpenRequest['mcpServers'];
    resolveMcpToolNaming?: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionMcpService['resolveToolNaming'];
    mcpServersStrictMode?: AgentSessionOpenRequest['mcpServersStrictMode'];
    mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
    mcpServerIdentities?: Readonly<Record<string, import('@/mcp/runtime/assignMcpWireNames').McpServerIdentity>>;
    getMcpToolContext?: () => import('@/mcp/runtime/resolveMcpToolIdentity').McpToolPolicyContext | null;
    skills?: AgentSessionOpenRequest['skills'];
    observeSkillUse?: (event: Pick<Extract<import('@happier-dev/protocol').AgentSessionRuntimeEvent, { kind: 'skill-usage' }>, 'skills'>) => Promise<void>;
    /** Prepared metadata-only fallback for this Run's actual Agent. */
    skillIndex?: string;
    /** The Project this Run took from its Session because none was chosen for it. */
    inheritedProject?: import('@happier-dev/protocol/workspaces/workspaceRefV1').QualifiedProjectKeyV1;
    /** Exact Session read Actions advertised by this occurrence's tool profile. */
    supportedSessionReadActions: readonly SessionRunPromptReadActionIdV1[];
    /** Releases only this Run's binding; the parent Session bridge is untouched. */
    dispose: () => void | Promise<void>;
}>;

/** The parent Session's durable transcript writer, re-scoped to one Run sidechain. */
export type NativeAgentSessionRunTranscriptTarget = Pick<ApiSessionClient,
    | 'updateMetadata'
    | 'enqueueAgentMessageCommitted'
> & Readonly<{
    sessionId: string;
    requiresDurableTurnCompletionMarker: true;
    sendAgentSessionMediaCommitted?: ApiSessionClient['sendAgentSessionMediaCommitted'];
    readHostTurnCompletionPublication?: (turnId: string) => Promise<void> | undefined;
    enqueueUserTextMessageCommitted?: ApiSessionClient['enqueueUserTextMessageCommitted'];
}>;

/**
 * Host-only Run scope supplied by the Execution Run bridge, which owns the
 * controller occurrence registry and the Run's sidechain identity.
 */
export type ExecutionRunHostRunScopeBinding = Readonly<{
    retainStartedSession?: NativeAgentSessionRunToolBindingRequest['retainStartedSession'];
    actionInvocation?: NativeAgentSessionRunToolBindingRequest['actionInvocation'];
    requesterAccountId?: string;
    runId: string;
    workDepth: number;
    sidechainId: string;
    readCurrentRunOccurrence: (runId: string) => ExecutionRunOccurrenceWitnessV1 | null;
    /** Publishes the materialized profile onto this exact controller occurrence. */
    publishSupportedSessionReadActions: (
        actionIds: readonly SessionRunPromptReadActionIdV1[],
        runtimeLifetimeSignal: AbortSignal,
    ) => void;
    /** Keeps the inherited Project in the launch record, so a reopen never derives it again. */
    retainInheritedProject: (project: NonNullable<NativeAgentSessionRunToolBinding['inheritedProject']>) => void;
    /**
     * The Run-sidechain-scoped transcript target. Custody is re-resolved on every
     * write, so a superseded or missing controller refuses there instead of
     * falling back to the parent Session's main transcript.
     */
    projectRunTranscriptSession: () => NativeAgentSessionRunTranscriptTarget;
}>;

export type NativeAgentSessionInteractionHostBinding = Readonly<{
    readRetainedCrewRunStarts?: (signal?: AbortSignal) => Promise<
      import('@happier-dev/protocol/sessions/crews/crewRowStartAvailabilityV1').RetainedCrewRunStartsV1 | null | undefined>;
    /** Exact currently admitted native turn, independent of stored metadata. */
    readCurrentTurnId?: () => string | null | undefined;
    readAppliedChildSelection?: import('@/agent/runtime/bridges/executionRun/runtime/openInputs').ExecutionRunAppliedParentSelectionReader;
    /** Parent Session custody used by the hidden retained Voice interaction. */
    session: Pick<ApiSessionClient,
        | 'sessionId'
        | 'getMetadataSnapshot'
        | 'updateMetadata'
        | 'updateAgentState'
        | 'enqueueAgentMessageCommitted'
    > & Partial<Pick<ApiSessionClient,
        | 'ownAccountId'
        | 'getProjectKey'
        | 'getServerBinding'
        | 'deliverRunToolAnswer'
        | 'getStoredContentEncryptionContext'
        | 'getMachineAdmissionTransport'
        | 'getServerFeaturesSnapshot'
        | 'getProjectKey'
        | 'readCurrentManagedDefaults'
        | 'readAdmittedUsageLimitRecoveryPreference'
        | 'publishUsageObservation'
        | 'hasOwnerMetadataAuthority'
        | 'publishRunHelperActivity'
        | 'fetchCommittedTranscriptLocalIdBaseline'
        | 'enqueueUserTextMessageCommitted'
        | 'sendAgentSessionMediaCommitted'
        | 'enqueueSessionEventCommitted'
        | 'enqueueSessionUserMessage'
        | 'enqueueSessionUserMessageWithDisposition'
        | 'checkWorkflowReturnAcceptance'
        | 'bindExecutionRunPendingInput'
        | 'subscribeExecutionRunPendingTarget'
        | 'subscribeToSessionConnectionState'
        | 'subscribeToHomeSaving'
        | 'listExecutionRunPendingDeliveryStatuses'
        | 'readWhetherPersonStoppedSinceInput'
        | 'blockExecutionRunPendingDelivery'
        | 'settleStoppedExecutionRunPendingInput'
        | 'markPendingProviderInputDispatched'
        | 'hasPendingProviderInput'
        | 'repeatUntilHomeAnswers'
        | 'getCommittedUserMessageSeq'
        | 'mutateSessionMessageReply'
        | 'readCommittedTranscriptMessageByLocalId'
        | 'releaseSessionMessageReplySourceTurn'
    >>;
    machineId: string;
    permissionHandler: Pick<ProviderEnforcedPermissionHandler, 'handleToolCall'>;
    /** Exact owning Session Account; never borrow the machine's signed-in Account. */
    readOwnerAccountCredentials?: () => Promise<import('@/persistence').StoredCredentials | null>;
    /** The parent's prepared title policy, shared by tool advertisement and admission. */
    readCodingPromptBehavior?: () => CodingPromptBehaviorV1 | null;
    /** Exact owning Session's current structured-input catalogs. */
    listSkills?: () => Promise<unknown>;
    readReferenceAction?: StructuredInputCatalogReaders['readReferenceAction'];
    /** Selects whose Widget names and Workflow titles one Run reads. */
    bindRunReferenceReads?: (run: Readonly<{ requesterAccountId?: string; authorization?: ExternalActionExecutionAuthorizationV1 }>) =>
        Pick<StructuredInputCatalogReaders, 'readReferenceAction' | 'readWidgetMentions'>;
    listVendorPlugins?: () => Promise<unknown>;
    /** Exact owning Session's current-generation Composer contribution resolvers. */
    resolveComposerReference?: StructuredInputComposerReferenceResolver['resolve'];
    resolveComposerAttachmentForDispatch?: ComposerAttachmentDispatchResolver;
    resolveSessionAttachment?: Parameters<typeof import('@/session/attachments/projectRawIngressSessionAttachmentsV1').projectRawIngressSessionAttachmentsV1>[0]['resolveSessionAttachment'];
    /** Parent hidden Voice Session's Account-Follow context seam. */
    prepareAccountVoiceFollowContext?: (input: Readonly<{
        executionRunId: string;
        requiredPrompt: string;
        signal: AbortSignal;
    }>) => Promise<SessionFollowPreparedContext | null>;
    /**
     * Composes this parent Session's effective tool profile for one Session-owned
     * Run through the existing Session MCP materialization owner. Absent for hosts
     * that have no tool profile to inherit.
     */
    composeRunToolBinding?: (
        request: NativeAgentSessionRunToolBindingRequest,
    ) => Promise<NativeAgentSessionRunToolBinding>;
    /** Opens an explicit Team selection, or the parent Session's current selection when omitted. */
    prepareRunTeamCredentialProviderBinding?: (request: Readonly<{
        runId: string;
        /** The Run's own Agent, which need not be its parent Session's. */
        agentId: string;
        selection?: TeamCredentialProviderModelSelectionV1;
    }>) => Promise<Readonly<{
        providerBinding: AgentSessionProviderBinding;
        environmentOverlay: SessionEnvOverlayV1;
        additionalRedactionValues: readonly string[];
        backgroundTaskRequest?: import('@/providers/broker/backgroundTaskRequest').BackgroundTaskBrokerRequest;
        cleanup(): void | Promise<void>;
    }> | null>;
}>;

export type BackendExecutionSurfaces = Readonly<{
    resolveCloudSource?: (
        selection: Parameters<NonNullable<AgentSessionRuntimeFactory['resolveCloudSourceDescriptor']>>[0],
    ) => Readonly<{
        descriptor: NonNullable<ReturnType<NonNullable<AgentSessionRuntimeFactory['resolveCloudSourceDescriptor']>>>;
        cloudCredentialPurpose?: AgentSessionRuntimeFactory['cloudCredentialPurpose'];
        cloudCliCredentialPurpose?: AgentSessionRuntimeFactory['cloudCliCredentialPurpose'];
    }> | null;
    resolveTerminalPresentation?: (
        selection: Parameters<NonNullable<AgentSessionRuntimeFactory['resolveTerminalPresentation']>>[0],
        /** Account settings of the person this start is for, when that isn't the Machine's own Account. */
        openAccountSettings?: (pluginId: string | undefined) => ScopedSettingsService,
    ) => ReturnType<NonNullable<AgentSessionRuntimeFactory['resolveTerminalPresentation']>>;
    terminalRuntime: AnyTerminalRuntimeOps | null;
    externalSession: ExternalSessionExecutionSurface | null;
    attach: (AttachSurfaceV1 & Partial<Pick<HostProviderCliAttachSurface, 'attachManaged' | 'prepareInvocation'>>) | null;
    handoff: HandoffSurfaceV1 | null;
    fork: ForkSurfaceV1 | null;
}>;

/** Captured admitted requester and original operation; never authored Run input. */
type ExecutionRunProjectLaunchPorts = Omit<Parameters<typeof import('@/daemon/agentRuntime/runnerAgentProjectLaunch').createRunnerAgentProjectLaunchInvocation>[0], 'cwd' | 'signal' | 'sessionId'>;
export type ExecutionRunProjectLaunchContext = ExecutionRunProjectLaunchPorts & Readonly<{
    materializeMemberRunConnectedServices?: import('@/daemon/connectedServices/runs/executionRunMaterialization').MaterializeMemberRunConnectedServices;
    /** Binds an admitted detached request to the native Run occurrence. */
    forRunLifetime?: (signal: AbortSignal) => ExecutionRunProjectLaunchPorts;
}>;

export type CreateCliExecutionRunBackendParams = Readonly<{
    /** Names whose admitted launch values take precedence over Project secrets. */
    admittedSecretEnvironmentNames?: readonly string[];
    /** The Run owner's admitted Preset values for Agent CLI selection. */
    presetAgentCliEnvironment?: Readonly<Record<string, string>>;
    functionTools?: AgentSessionOpenRequest['functionTools'];
    nativeProcessOwner?: ReturnType<typeof import('@/plugins/runtime/invocation/services/exec').createNativeProcessCustodyForHost>;
    /** Host-only actual transport publication; never an Agent SDK request field. */
    onToolNormalizationSource?: (source: import('@happier-dev/protocol/tools/v2/meta').ToolNormalizationSourceV3) => void;
    /** Current Run attachment, captured once by each new Action admission. */
    readApprovalProfileSelection?: () => Readonly<{
        approvalProfileId: string | null;
        approvalProfileTeamOrGroupDerived: boolean;
    }>;
    /** Host-private detached Workflow controller; never part of the Agent SDK. */
    workflowActionContext?: import('@/plugins/runtime/invocation/services/types').WorkflowAgentActionContext;
    projectLaunchContext?: ExecutionRunProjectLaunchContext;
    /** Admitted Project selection; detached Runs never derive it from a working directory. */
    projectContext?: import('@happier-dev/protocol/projects/projectSessionDefaultsSelectionV1').ProjectSessionDefaultsContextSelectionV1;
    /** Original retained Run operation when Project IO belongs to its daemon host. */
    projectSetupOperation?: import('@/workspaces/projectSetup/projectSetupExecution').ProjectSetupOperationContext;
    /** Read after the existing controller is registered, before native cold open. */
    resolveProjectSetupOperation?: () => import('@/workspaces/projectSetup/projectSetupExecution').ProjectSetupOperationContext | undefined;
    /** Whether the daemon holds this Run's launch for a person's answer about the Project's setup steps. */
    onProjectSetupQuestion?: (open: boolean) => void;
  cwd: string;
  machineId?: string;
    runId?: string;
    controllerOccurrenceId?: string;
    callId?: string;
    sidechainId?: string;
    /** Host-authored ownership scope; detached Runs cannot consume parent Session services. */
    scope: ExecutionRunRetainedInteractionScope;
    getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider;
    readOwnTurnWorkAuthority?: NonNullable<Parameters<typeof import('@/agent/executionRuns/policy/runScopedExecutionPermissionHandler').createRunScopedExecutionPermissionHandler>[0]['readOwnTurnWorkAuthority']>;
    backendId: string;
    backendTarget?: BackendTargetRefV2Input;
    runnerAgentTarget?: import('@happier-dev/protocol').AgentExecutionTargetV1;
    resolveRunnerExecutable?: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunOpenRequest['resolveRunnerExecutable'];
    runnerConnectedAccountPurposes?: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunOpenRequest['runnerConnectedAccountPurposes'];
    runnerConnectedAccountMaterialization?: import('@happier-dev/plugin-sdk/agents/runtime').AgentExecutionRunOpenRequest['runnerConnectedAccountMaterialization'];
    modelId?: string;
    modelSelection?: PersonalSessionModelRef;
    modelSelectionSource?: 'explicit' | 'inherited';
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
    configuration?: AgentSessionConfigurationSnapshot;
    runtimeDescriptorV1?: PortableRuntimeDescriptorV1;
    providerBinding?: AgentSessionProviderBinding;
    /** Selected-model fact captured once by host runtime preparation. */
    selectedModelSupportsStructuredOutput?: boolean;
    revalidateProviderBeforeOpen?: () => Promise<Readonly<
        { ok: true } | { ok: false; error: ProviderErrorV1 }
    >>;
    sanitizeProviderDiagnosticText?: (value: string) => string;
    /** Host-only read for the installed requester's reviewed checkout at native open. */
    readReviewProjectInstructions?: (signal: AbortSignal) => Promise<readonly string[]>;
    permissionMode: string;
    workspaceWrites?: RoleWorkspaceWritesV1;
    workflowTriggerAsk?: true;
    nativeSandbox?: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionConfigurationSnapshot['nativeSandbox'];
    nativeUsageLimitWaiting?: false;
    /** The installed Account represented by unnamed owner input. Host-only. */
    runtimeAccountId?: string;
    /** Host-only active-turn authority; never a public backend request field. */
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
    reviewVerification?: import('@happier-dev/protocol/reviews/reviewRoundBindingV1').ReviewVerificationScopeV1;
    actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionV1').ActionRequestAttributionV1;
    accountSettings?: AccountSettings | null;
    resolveAccountSettingsSnapshot?: import('@/settings/accountSettings/activeAccountSettingsSnapshot').AccountSettingsSnapshotResolver;
    start?: ExecutionRunBackendStartContext | null;
    isolation?: ExecutionRunBackendIsolation;
    /** Host-only owning Happier Session id for the Run scope; absent for detached Runs. */
    happierSessionId?: string;
    /** Host-only Session service custody for retained multi-turn Voice. */
    sessionInteractionHost?: NativeAgentSessionInteractionHostBinding;
    /**
     * Host-only Session-owned Run scope from the Execution Run bridge. Present
     * only for a Run owned by a Happier Session; detached Runs have no parent
     * occurrence registry, sidechain, or inherited tool profile.
     */
    sessionOwnedRunScope?: ExecutionRunHostRunScopeBinding;
    /** Captures the Run materialization's activation; never uses parent Session auth. */
    connectedServiceRuntimeAuthRefresh?: RuntimeAuthRefreshViaDaemon;
    /** Exact successful native turn evidence, not admission or parent Session activity. */
    connectedServiceRuntimeTurnCompleted?: () => Promise<void>;
    /** Shared daemon recovery, bound to this Run's current materialization. */
    prepareRuntimeFailureRecovery?: (input: Readonly<{
        diagnostic: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>['diagnostic'];
        providerSessionId: string | null;
        interruptedOriginId: string;
        signal: AbortSignal;
        onRecoveryWaiting?: (recovery: import('@happier-dev/protocol').SessionUsageLimitRecoveryV1) => void;
    }>, mode?: 'provider_refusal_only') => Promise<Readonly<{
        status: 'continue';
        input: string;
        /** Called after the failed native occurrence has released its state. */
        prepareResume(): Promise<AgentLaunchEnvironment | undefined>;
        onResumed?(): void;
    }> | Readonly<{ status: 'failed' }>>;
}>;

export type CliSessionRuntime = HostSessionRuntimePlan;
export type CliExecutionRunRuntime = ExecutionRunHostRuntime;

export type CliRuntimeCore = RuntimeCore<
    unknown,
    CliSessionRuntime,
    CreateCliExecutionRunBackendParams,
    CliExecutionRunRuntime
>;

export type CliEngineAdapter = EngineAdapter<
    unknown,
    CliSessionRuntime,
    CreateCliExecutionRunBackendParams,
    CliExecutionRunRuntime
>;

export type EngineResolutionDiagnosticCode =
    | 'engine_backend_missing'
    | 'engine_plugin_backend_surface_missing'
    | 'engine_plugin_backend_surface_static_mismatch'
    | 'engine_plugin_daemon_module_load_failed'
    | 'engine_plugin_backend_surface_handler_invalid'
    | 'engine_plugin_registry_diagnostic';

export type EngineResolutionDiagnostic = Readonly<{
    code: EngineResolutionDiagnosticCode;
    message: string;
    backendId: string;
    agentId?: string;
    pluginId?: string;
    detailCode?: string;
    details?: import('@/plugins/validation/diagnostics/types').PluginCompatibilityDiagnostic['details'];
}>;

export type EngineResolutionSelectedSource = 'system' | 'managed' | 'plugin';
export type EngineResolutionProvenance = ResolvedContributionProvenance;
export type EngineResolutionBackend = ResolvedAgentRuntimeContribution;
export type EngineResolutionAgent = ResolvedAgentContribution;

export type BackendRuntimeOwnerKind = 'plugin_engine';

export type BackendRuntimeOwnerCandidate = Readonly<{
    kind: BackendRuntimeOwnerKind;
    ownerId: string;
    provenance: EngineResolutionProvenance;
    pluginId?: string;
}>;

export type BackendRuntimeOwnerResolution = Readonly<{
    backendId: string;
    selected: BackendRuntimeOwnerCandidate | null;
    candidates: readonly BackendRuntimeOwnerCandidate[];
}>;

export type EngineAdapterResolution = Readonly<{
    backendId: string;
    agentId: string;
    provenance: EngineResolutionProvenance;
    selectedSource?: EngineResolutionSelectedSource;
    runtimeOwner: BackendRuntimeOwnerResolution;
    backend: EngineResolutionBackend;
    agent: EngineResolutionAgent;
    engineAdapter: CliEngineAdapter;
    executionSurfaces: BackendExecutionSurfaces;
    diagnostics: readonly EngineResolutionDiagnostic[];
    publishHostEvent?: (event: HostSemanticEventV1) => void;
}>;

export type ResolvedCliEngineRegistry = Readonly<{
    contributions: ResolvedContributionRegistry;
    /** Builds the admitted execution-run profile catalog from the current serving runtime snapshot. */
    resolveExecutionRunProfileCatalog(
        options?: import('@/agent/executionRuns/profiles/intentRegistry').ExecutionRunProfileCatalogOptions,
    ): Promise<import('@/agent/executionRuns/profiles/intentRegistry').ExecutionRunProfileContributionCatalog>;
    resolveForBackendId(backendId: string): Promise<EngineAdapterResolution | null>;
    /**
     * Contribution-addressed resolution preserves the exact configured instance. A person's own Agent is read from
     * `definitionAccount`, or from the Account signed in here when none is named. One that came with the start is used as it is.
     */
    resolveForAgentTarget(target: import('@happier-dev/protocol/agents/executionTargetV1').AgentExecutionTargetV1,
        definitionAccount?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1,
        suppliedDefinition?: import('./engineRegistry/accountConfiguredAcp').SessionSuppliedAcpDefinition): Promise<EngineAdapterResolution | null>;
    resolveExecutionSurfaces(backendId?: string | null): Promise<BackendExecutionSurfaces>;
}>;

export function createEmptyBackendExecutionSurfaces(): BackendExecutionSurfaces {
    return {
        terminalRuntime: null,
        externalSession: null,
        attach: null,
        handoff: null,
        fork: null,
    };
}
