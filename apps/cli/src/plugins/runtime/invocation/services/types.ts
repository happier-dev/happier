import type {
    PluginPath,
    PluginInvocationCaller,
    PluginServices,
    JsonValue,
} from '@happier-dev/plugin-sdk';
import type {
    PluginInvocationSurface } from '@happier-dev/plugin-sdk/interactions';
import type {
    ActionExecutorContext,
    PluginMachineMaterializationRefV1,
} from '@happier-dev/protocol';
import type { PluginUiSelectedActionInputCarrierV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginSourceCustody } from '@/plugins/runtime/sourceAuthority';
import type {
    HostCurrentSessionUiServices,
} from '@/agent/runtime/state/currentSessionUiTypes';
import type { PluginSessionAccessScope } from '@/session/services/pluginSessionsInventory';
import type { ProcessOwnerRef } from '@/processes/ownerTag';
import type { ConnectedAccountHostAccessScope } from '@happier-dev/cli-common/connectedAccounts';

/** Host-private enrollment in the production invocation's existing redactor. */
export type BeginPluginInvocationDiagnosticScope = (
    scope: Readonly<{ pluginId: string; occurrenceId: string; correlationId: string }>,
    signal: AbortSignal,
    input: JsonValue,
    secretInputPaths: readonly string[],
) => void;

import type { AgentInvocationTurnAdmissionWitness } from '@happier-dev/agent-session-host/runtimeTurnAdmissionWitness';

export type { AgentInvocationTurnAdmissionWitness } from '@happier-dev/agent-session-host/runtimeTurnAdmissionWitness';

/** Exact host Run controller's Workflow identity and existing terminal failure sink. */
export type WorkflowAgentActionContext = Readonly<{
    readRunId(): string | undefined;
    fail(error: Error): void;
}>;

/**
 * Secret-free authority retained inside the host while an external PAT
 * invocation crosses an installed contributed Action. Plugin code never sees
 * this value; only the incumbent Actions service projects it onto nested host
 * Action calls.
 */
export type PluginExternalActionContext = Readonly<{
    authority: 'account_automation' | 'present_user';
    serverId: string;
    serverIdentityId: string;
    actionRequestId: string;
    externalActionCredential?: NonNullable<ActionExecutorContext['externalActionCredential']>;
    externalActionExecutionAuthorization: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>;
    externalActionTarget: NonNullable<ActionExecutorContext['externalActionTarget']>;
    prepareNestedApprovalKeyEvidence?: ActionExecutorContext['prepareNestedApprovalKeyEvidence'];
    signExternalActionApprovalInput?: NonNullable<ActionExecutorContext['signExternalActionApprovalInput']>;
    prepareSelectedResourceWatch?: () => Promise<void>;
}>;

export type PluginInvocationServicesSeed = Readonly<{
    /** Hook invocations can use only Session inventory custody admitted by their dispatcher. */
    requireAdmittedSessionInventoryRequester?: true;
    /** Exact Account admitted by the host for a retained Event binding or declared handler. */
    hostEventAccountAudience?: import('./events').HostEventAccountAudience;
    /** Action admission result. Null means the Action has no attributed requester. */
    admittedRequesterAccountId?: string | null;
    approvedCollections?: import('@/daemon/sessionEncryption/requesterAccountActionContext').ApprovedAskCollectionData;
    /** Design Build publication consumes only a Home scope the requester personally approved. */
    audienceApproval?: import('@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1').ArtifactDesignBuildAudienceApprovalV1;
    audienceApprovalAuthorization?: ActionExecutorContext['externalActionExecutionAuthorization'];
    /** Exact picture bytes held only while this invocation proceeds without waiting. */
    readAdmittedBuildImage?: import('../designBuildAudience').DesignBuildAudiencePreparation['readAdmittedBuildImage'];
    /** Local adopted-source lookup bound to the exact admitted Account and occurrence. */
    readCheckpointedSourceAutomation?: import('@happier-dev/plugin-sdk/events').EventsService['readCheckpointedSourceAutomation'];
    /** Account custody retained by the Session admission; never an SDK operand. */
    requesterAccount?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
    /** Another person's request without their own Saved Secret custody; Account Secret reads refuse. */
    requesterSavedSecretCustodyWithheld?: true;
    /** Decided once when the Action is admitted: another person's work doesn't use what is the executing Account's own. */
    accountUseRefusal?: NonNullable<ReturnType<typeof import('@happier-dev/protocol/actions/actionRequestAttributionV1').readAccountChangeRefusalV1>>;
    growthPlacementAccount?: import('./growthPlacement').GrowthPlacementAccount;
    homeMediaReadFeatures?: () => Promise<import('@/features/serverFeaturesClient').CliServerFeaturesSnapshot | undefined>;
    /** Exact host-admitted managed data role; no role, link, or ref reaches plugin input. */
    readDataRole?: NonNullable<PluginServices['secrets']['readDataRole']>;
    /** Captured deployment-owner attachment; no public context or credential operand. */
    databaseEngines?: PluginServices['databaseEngines'];
    localInference?: PluginServices['localInference'];
    worktreeEnvironment?: PluginServices['worktreeEnvironment'];
    deploymentDatabases?: PluginServices['deploymentDatabases'];
    /** Exact resource admission, captured by the host before the handler starts. */
    managedWorkloads?: PluginServices['managedServices']['observeWorkload'];
    /** Host-private current Run attachment; never projected into plugin context. */
    readApprovalProfileSelection?: import('@/agent/runtime/registry/engineRegistryTypes').CreateCliExecutionRunBackendParams['readApprovalProfileSelection'];
    /** Bound by the actual Domain admission, never by plugin-authored operands. */
    machineConnectorSecrets?: PluginServices['machineConnectorSecrets'];
    /** Exact role source acquisition captured by the deployment admission owner. */
    deploymentSource?: Pick<Parameters<typeof import('@/deployments/targets/ownServer/exactCommitRelease').createDeploymentSourceMaterializationPort>[0], 'admit'> & Readonly<{
        identity: Readonly<Pick<import('@happier-dev/plugin-sdk').DeploymentSourceMaterializationRequestV1, 'environmentId' | 'deploymentId'>>;
        onUploadPhase?: import('@happier-dev/protocol/actions/executor/types').HostReviewedChildInvocationServicesV1['deploymentUploadPhase'];
        createExecEnv?(source: import('@happier-dev/plugin-sdk').DeploymentSourceMaterializationV1, signal: AbortSignal, retainCleanup: NonNullable<PluginInvocationServicesSeed['retainCleanup']>): import('@happier-dev/plugin-sdk/exec').DeploymentExecEnvPortV1;
    }>;
    /** Exact shared-save id/purpose/audience reviewed by the root Action. */
    sharedSaveAdmission?: import('@/plugins/runtime/context/secrets').PluginSharedSaveAdmission;
    /** Host-private binding to a detached Workflow Agent's live controller. */
    workflowActionContext?: WorkflowAgentActionContext;
    /** Attached to every daemon invocation, a guest's too; it says nothing about whom the work is for. */
    demandBackgroundService?: PluginServices['backgroundServices']['demand'];
    /** Host invocation identity; never projected into the public plugin context. */
    processOwner?: ProcessOwnerRef;
    /** Exact host-admitted managed row; never plugin input or SDK context. */
    managedBootstrapCredential?: ManagedBootstrapCredentialInvocationBinding;
    managedSshHostTrust?: import('@happier-dev/protocol/actions/executor/types').HostReviewedChildInvocationServicesV1['managedSshHostTrust'];
    /** Host-admitted complete native apply; never copied from Action operands. */
    managedNativeCredentials?: ManagedNativeCredentialInvocationBinding;
    /** Canonical invocation owner retains private material cleanup. */
    retainCleanup?(cleanup: Readonly<{ dispose(): Promise<void> }>): void;
    /** Host-only observed read authority withdrawal; never a plugin-authored event. */
    retireReadObservation?(): void;
    /** Host-only absence of an admitted Session-list corpus. */
    sessionListAccess?: import('@happier-dev/protocol').ActionExecutorContext['sessionListAccess'];
    plugin: Readonly<{ id: string; version: string }>;
    contribution: Readonly<{ id: string; qualifiedId: string }>;
    /** Exact process-local occurrence; never plugin-authored invocation input. */
    occurrenceId: string;
    /** Durable source custody; never plugin-authored invocation input. */
    sourceCustody?: PluginSourceCustody;
    correlationId: string;
    /** Originating host request identity; never an authorization operand. */
    requestId?: string;
    surface: PluginInvocationSurface;
    /** Host-stamped provenance for a nested target invocation. */
    caller?: PluginInvocationCaller;
    /** Private initiating Action provenance; not projected into the SDK context. */
    initiatingActionCaller?: import('@happier-dev/protocol/actions').ActionCaller;
    /** Descriptive fact from authenticated host-control transport, never SDK input. */
    startedBy?: import('@happier-dev/protocol').WorkflowRunStartedByV1;
    /** Host-private external PAT authority; never projected into plugin input/context. */
    externalActionContext?: PluginExternalActionContext;
    /** Original host-admitted Action source; never part of the public plugin context. */
    approvalContext?: ActionExecutorContext;
    authorizeWorkspaceWrite?: () => Promise<void>;
    /** Normalized operands captured by the admitted Action owner, never discovery metadata. */
    actionInput?: unknown;
    /** Invocation-local source selection shared by enumeration and nested dispatch. */
    resolveAccountSourceMachine?(signal?: AbortSignal): ReturnType<typeof import('../actions/accountMachineActionTransport').resolveAccountMachineSourceActionMachine>;
    /** Existing issuer's admitted whole-operation parent; never public plugin input. */
    reviewedParent?: import('@happier-dev/protocol/actions/actionExecutor').HostReviewedParentV1;
    /** The reviewed parent is the person's bare own-UI press or typed command, not a completed review: it admits the
     * pressed Action's own host effects, never another contributed Action's policy. */
    reviewedParentByPress?: true;
    /** Exact parent operands a person confirmed while this invocation waited. */
    currentIntentParent?: PluginInvocationServicesSeed['reviewedParent'];
    /** A saved Design Allow answers only the current Artifact update. */
    scopedArtifactId?: string;
    /** The Ask in which a person confirmed those operands. */
    artifactId?: string;
    /** The person who said yes to those operands, when the approval names one. */
    approvedBy?: Readonly<{ accountId: string }>;
    /** The handler admission owner's own-UI decision; host-private, never an SDK operand. */
    presentUserIntent?: 'confirmed';
    /** Existing finite operation owns nested effect progress and early transport acceptance. */
    finiteOperation?: Readonly<{
        operationAcceptance: NonNullable<ActionExecutorContext['operationAcceptance']>;
        operationOwnerUpdate: NonNullable<ActionExecutorContext['operationOwnerUpdate']>;
    }>;
    /** Produced only after the real Action declaration and normalized input were admitted. */
    fileDownload?: Readonly<{ destinationId: string; retirementSignal: AbortSignal;
        operationAcceptance?: ActionExecutorContext['operationAcceptance'];
        operationOwnerUpdate?: ActionExecutorContext['operationOwnerUpdate'];
        publish: NonNullable<ActionExecutorContext['prepareFileDownload']> }>;
    fileUpload?: NonNullable<PluginServices['fs']['receiveUpload']>;
    /** Accepted finite invocation cause; a live turn reader, when present, supersedes it. */
    actionRequestAttributionV1?: import('@happier-dev/protocol/actions/actionRequestAttributionV1').ActionRequestAttributionV1;
    /**
     * Host-private dispatch-time lookup for this invocation's own current
     * materialization. It deliberately prevents a service from capturing
     * caller authority at invocation construction.
     */
    resolveCurrentPluginMaterializationRef?(): PluginMachineMaterializationRefV1 | null;
    /** Current exact Machine/source authority, resolved by the runtime registry. */
    resolveCurrentPluginExecutionOrigin?(signal?: AbortSignal): Promise<import('@happier-dev/protocol').PluginMachineExecutionOriginV1 | null>;
    /** Untrusted, transient settlement from one mounted UI caller. */
    selectedActionInputCarrier?: PluginUiSelectedActionInputCarrierV1;
    /** Re-read that mounted caller at the final provider-effect boundary. */
    isMountedCallerCurrent?: () => boolean | Promise<boolean>;
    /** Host-only exact current targeted declarations, never an SDK capability. */
    readCurrentTargetedDeclarations?(signal?: AbortSignal): Promise<import('@happier-dev/cli-common/plugins/registration').TargetedContributionManifestSnapshot>;
    session?: Readonly<{ id: string }>;
    currentSession?: HostCurrentSessionUiServices;
    signal: AbortSignal;
    /** Existing plugin-generation retirement; closes open access, not admitted finite work. */
    retirementSignal?: AbortSignal;
    /** Host-stamped only for target-hook invocations to fence nested action interception. */
    bypassActionInterception?: true;
    /** Host-private lifetime for invocation-scoped diagnostic credential leases. */
    redactionLifetimeSignal?: AbortSignal;
    taskEditSettlementSignal?: AbortSignal;
    /** Host-private current-turn authority for runner-owned privileged effects. */
    readActiveTurnAdmissionWitness?(): AgentInvocationTurnAdmissionWitness | null;
    isOccurrenceCurrent(): boolean;
    /** Diagnostic read from the same runtime owner as the captured Action occurrence. */
    readCurrentOccurrenceId?(): string | null;
}>;

export type ManagedBootstrapCredentialInvocationBinding = import('@happier-dev/protocol/actions/executor/types').ManagedBootstrapCredentialInvocationBinding;

export type PluginProviderOperationsSource = Readonly<{
    bind(binding: Readonly<{
        signal: AbortSignal;
        isCurrent(): boolean;
        approvalContext?: ActionExecutorContext;
    }>): PluginServices['providers'] | null;
}>;

export type PluginConnectedAccountBindingScope = ConnectedAccountHostAccessScope;

export type ManagedNativeCredentialInvocationBinding = Readonly<{
    role: 'nativeCredentialApply';
    bindings: ReadonlyMap<string, Readonly<{
        readRenderedHeaders(): Promise<
            | Readonly<{ ok: true; headers: Readonly<Record<string, string>> }>
            | Readonly<{ ok: false; error: import('@happier-dev/protocol/providers/errors').ProviderErrorV1 }>
        >;
    }>>;
}>;

/**
 * Host-private invocation identity and captured resource-routing facts.
 * Concrete service construction owns availability.
 */
export type PluginInvocationServiceBinding = Readonly<{
    /** Physical HTTP transport for the exact admitted Automation Event source Action. */
    watcherHttpAdapter?: import('../../fetch/service').PluginHttpRuntimeAdapter;
    kind: 'plugin_invocation_service_binding_v1';
    id: string;
    occurrenceId: string;
    /**
     * Host-owned Account Data currentness for invocation paths whose ordinary
     * seed currentness is synchronous but whose committed authority is async.
     * Only the Account Data owner consumes this terminal mutation fence.
     */
    accountStorageCurrentness?: () => boolean | Promise<boolean>;
    /**
     * Host-owned push revocation for the exact current Connected Account
     * configuration snapshot, shared by requests and long-lived transports.
     */
    networkRevocationSignal?: AbortSignal;
    /**
     * Host-owned Session row constraints, including exact caller custody when
     * present. Manifest declarations do not set these constraints.
     */
    sessionScopes?: readonly PluginSessionAccessScope[];
    /** Channels ingress may admit a Session from a host-read Account row. */
    channelIngressSessions?: true;
    /** Declared whole-checkout operations selected for this contribution. */
    worktreeCheckoutAccess?: Readonly<{ read: boolean; write: boolean }>;
    connectedAccountScopes?: readonly PluginConnectedAccountBindingScope[];
    /**
     * Host-private operation lease identity for one target-Action invocation.
     * Plugin code never receives or chooses this identifier.
     */
    exactPurposeBindingSubjectId?: string;
    /** Same requester purpose owner that admitted this operation and produced its subject. */
    connectedAccountsOwner?: import('./connectedAccounts').StablePluginConnectedAccountsOwner;
    /** Finite requester-selected materialization for the admitted HTTP purpose. */
    selectedHttpPurposeOwner?: Pick<import('./connectedAccounts').StablePluginConnectedAccountsOwner, 'materialize'>;
    /** Host-selected tool resolution for this invocation. */
    systemTools?: import('../../exec/privateContract').ExecSystemToolServiceV1;
    /** Host-private managed bootstrap output observer; not an SDK capability. */
    execInvocationSignal?: AbortSignal;
    execOutputObserver?: (output: import('@happier-dev/plugin-sdk/exec').PluginProcessOutput) => void;
    /** Host-private input of an admitted managed `stream` channel; not an SDK capability. */
    execChannelInput?: (process: Pick<import('@happier-dev/plugin-sdk/exec').PluginProcessHandle, 'write' | 'closeStdin'>) => () => void;
    /** Containing task's budget; only an explicitly selected invocation process consumes it. */
    execInvocationTimeoutMs?: number | null;
}>;

export type PluginFileSystemRoots = Readonly<{
    pluginData: string;
    workspace?: string;
    projects: ReadonlyMap<string, string>;
}>;

export type CreatePluginInvocationServices = (
    seed: PluginInvocationServicesSeed,
    binding: PluginInvocationServiceBinding,
) => PluginServices;

export type CreateAgentInvocationServices = (
    params: Readonly<{
        readApprovalProfileSelection?: PluginInvocationServicesSeed['readApprovalProfileSelection'];
        workflowActionContext?: WorkflowAgentActionContext;
        actionRequestAttributionV1?: ActionExecutorContext['actionRequestAttributionV1'];
        /** Host-owned execution placement; conveys no approval or caller authority. */
        actionTarget?: ActionExecutorContext['externalActionTarget'];
        /** Captured receiving ingress for nested Actions; never supplied by Agent code. */
        approvalContext?: ActionExecutorContext;
        processOwner?: ProcessOwnerRef;
        pluginId: string;
        pluginVersion: string;
        agentId: string;
        occurrenceId: string;
        correlationId: string;
        /** Exact preflight operation's existing Connected Account custody. */
        exactPurposeBindingSubjectId?: string;
        /** Account owner admitted by the host for this exact operation. */
        connectedAccountsOwner?: import('./connectedAccounts').StablePluginConnectedAccountsOwner;
        selectedHttpPurposeOwner?: PluginInvocationServiceBinding['selectedHttpPurposeOwner'];
        cwd: string;
        environment?: Readonly<Record<string, string>>;
        /** Host-owned auxiliary callback lifetime; never accepted from plugin input. */
        auxiliaryNativeOperation?: Readonly<{
            retainCleanup(cleanup: Readonly<{ dispose(): Promise<void> }>): void;
        }>;
        /** Captured Run-native placement; Account/result ownership remains on the invocation seed. */
        nativeOperation?: import('@/daemon/agentRuntime/executionRunNativeOperation').ExecutionRunNativeOperation;
        /** Native isolation context already admitted for a stopped Session control. */
        sessionControlAgentIsolation?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext;
        /** Captured host preparation; generic Exec stays nonactivating. */
        prepareAgentNativeLaunch?: import('./exec').HostAgentNativeLaunchPreparation;
        /** Captured host authority, rechecked by the physical Exec owner before launch. */
        assertLaunchCurrent?: (signal: AbortSignal) => Promise<void>;
        projectSetupOperation?: import('@/workspaces/projectSetup/projectSetupExecution').ProjectSetupOperationContext;
        /** Told while the daemon holds this Run's launch for a person's answer about the Project's setup steps. */
        onProjectSetupQuestion?(open: boolean): void;
        /** Admitted Run Preset for executable resolution on the installed Account's computer. */
        presetAgentCliEnvironment?: Readonly<Record<string, string>>;
        /** Host-private exact managed launch; plugin code never receives this binding. */
        agentCliLaunch?: import('@/packagedRuntime/managedTools/agentCliLaunchSpec').BoundAgentCliLaunchSpec;
        providerBindingActive?: boolean;
        signal: AbortSignal;
        session?: Readonly<{
            id: string;
            current: HostCurrentSessionUiServices;
        }>;
        /** Host-private interaction/presentation binding for a detached Run; never creates context.session. */
        currentSession?: HostCurrentSessionUiServices;
        readActiveTurnAdmissionWitness?():
            AgentInvocationTurnAdmissionWitness | null;
        isOccurrenceCurrent(): boolean;
    }>,
    ) => Promise<PluginServices>;

export type CreatePluginInvocationServiceBinding = (
    occurrenceId: string,
    id: string,
) => PluginInvocationServiceBinding;
