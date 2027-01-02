/**
 * Common RPC types and interfaces for both session and machine clients
 */

import type { SocketRpcContent } from '@happier-dev/sync-client';
import type { SocketRpcAuthorizationContext } from '@happier-dev/protocol/rpc';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions';
import type { AdmittedRequesterSessionBootstrap, RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import type {
    SocketRpcRequestPayload,
    SocketRpcWorkflowProjectFilesCopyAdmissionV1,
    SessionActionRpcOriginV1,
    SocketRpcTransportAcknowledgementV1,
    SocketRpcMachineAdmissionContextV1,
    WorkspaceSyncSourceRoutingV1,
    WorkspaceSyncTargetRoutingV1,
    WorkspaceSyncSourceWriterTargetRoutingV1,
    WorkspaceSyncSeedRoutingV1,
} from '@happier-dev/protocol/socketRpc';

/**
 * Generic RPC handler function type
 * @template TRequest - The request data type
 * @template TResponse - The response data type
 */
/**
 * Host-private Action context. In-process callers retain it directly; the daemon's
 * peer-admitted local Session channel projects only its serializable start facts.
 * It never exists in a public RPC request payload.
 */
export type RpcLocalActionContext = Readonly<Partial<Pick<
    ActionExecutorContext,
    'surface' | 'authority' | 'callerPermissionMode' | 'causalPermissionAuthority' | 'workspaceWrites' | 'callerInputConstraints' | 'actionRequestId' | 'actionCaller'
    | 'externalActionExecutionAuthorization' | 'approvalOrigin' | 'approvedActionReplay' | 'presentUserConfirmation' | 'mountedSelectedActionInput'
    | 'presentUserApproval' | 'actionRequestAttributionV1' | 'workStartPreferencesV1' | 'handoffTargetReplacementApproval' | 'continueHandoffRecap'
    | 'originalActionEnvelope' | 'prepareNestedApprovalKeyEvidence' | 'signExternalActionApprovalInput' | 'externalActionTarget' | 'runtimeAccountId' | 'runtimeRunId' | 'serverId' | 'sessionAroundRunOptions'
    | 'agentStartContext' | 'startedCrewRunRow' | 'startedCrewRunRole' | 'agentStartWorkDepth' | 'agentStartWorkspaceWrites' | 'approvalProfileId' | 'approvalProfileTeamOrGroupDerived' | 'sessionAgentSpawnPolicyV1' | 'actionAutomationPort'
    | 'authenticatedLocalRootCustody' | 'admittedHostWorkflowRequester' | 'hostReviewedChild' | 'admittedPresetSecretBindingsV1'
    | 'reviewVerification' | 'bypassApprovals' | 'admittedWorkflowStepStart' | 'workflowRoleReferences' | 'executionRunLaunchOrigin' | 'sessionInputSource'
    | 'workflowUsageLimitRecoveryPreference' | 'admittedRestrictedSessionRunStart'
>> & {
    /** Admitted headless Resume invocation, retained only through the in-process native launcher. */
    resumeActionContext?: ActionExecutorContext;
    /** A Home-admitted person starting a Run through the peer-admitted local Session channel. */
    admittedSessionRunStarter?: Readonly<{
        sessionId: string;
        accountId: string;
        useSessionSelection?: true;
        /** Opened at ingress and carried on the private daemon-to-Session channel. */
        guestWorkKey?: string;
    }>;
    /** The daemon verified this terminal request against the guest's retained Review. */
    admittedReviewRound?: Readonly<{ sessionId: string; accountId: string; runId: string; reviewId: string }>;
    /** Native requester already qualified for this attached Workflow Start by the local daemon. */
    admittedWorkflowRunNativeRequester?: import('@/agent/runtime/session/process/executionRunSnapshotProtocol').ExecutionRunNativeRequesterIdentity | null;
    /** Preset already admitted for this attached Workflow Start by the local daemon. */
    admittedWorkflowRunLaunchPreset?: import('@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1').RestrictedStartLaunchProfileV1;
    /** Exact common-issuer child retained by an in-process execution-run handoff. */
    reviewedChildActionContext?: ActionExecutorContext;
    /** Reviewed answer bound to one Session and response by the peer-admitted daemon. */
    reviewedQuestionAnswerDigest?: string;
    /** Exact Workflow invocation store, admitted only by an in-process host. */
    executionRunPermissionRequestStore?: unknown;
    executionRunWorkflowObservationSink?: unknown;
    /** Identity from the admitted in-process Workflow caller; never transported in RPC input. */
    executionRunWorkflowRunId?: string;
    workflowTriggerAsk?: true;
    /** Claimed step from the in-process Workflow caller; never RPC input. */
    workflowSessionInput?: Extract<ActionExecutorContext['workflowSessionInput'], { purpose: 'invocation' }>;
    executionRunWorkflowScope?: ActionExecutorContext['executionRunWorkflowScope'];
    /** That same Run's accepted origin Session, as its Workflow context stamped it; never RPC input. */
    executionRunWorkflowOriginSessionId?: string;
    /** Accepted Workflow Machine ceiling from the in-process host, never RPC input. */
    executionRunTargetMachineId?: ActionExecutorContext['executionRunTargetMachineId'];
    operationProgress?: ActionExecutorContext['operationProgress'];
    operationAcceptance?: ActionExecutorContext['operationAcceptance'];
    runActionOperation?: ActionExecutorContext['runActionOperation'];
    operationOwnerUpdate?: ActionExecutorContext['operationOwnerUpdate'];
    operationCancellation?: ActionExecutorContext['operationCancellation'];
    operationReview?: import('@/daemon/actionOperations/actionOperationTypes').ActionOperationReviewContinuation;
    /** The controller owns graph retirement. The target reaches this port after cleanup. */
    retirePreparedWorkspaceCopy?: () => Promise<void>;
    requesterWorkAttributionV1?: RequesterWorkAttributionV1;
    /** Exact startup Action retained by its in-process issuer; never an RPC field. */
    setupAutostart?: import('@/workspaces/projectSetup/projectSetupAutostart').ProjectSetupAutostartContext;
    /** Captured Account Environment read; never serialized or accepted from a Process DTO. */
    processEnvironmentRead?: (target: Readonly<{ serverId: string; environmentId: string }>) => Promise<boolean>;
    serviceHistoryEnvironmentRead?: (environmentIds: readonly string[]) => Promise<ReadonlySet<string>>;
    /** Home-resolved access to the exact Session supplying this SCM workspace. */
    scmSessionWorkspace?: Readonly<{ sessionId: string; access: 'edit' | 'owner' }>;
    /** The accepted Review capture's exact location, retained only across a local SCM invocation. */
    scmReviewReplayPlacement?: Readonly<{ machineId: string; sessionId: string; cwd: string }>;
    /** The originating Action's reader for this captured source, passed only in-process. */
    scmPullRequestComparisonRead?: Readonly<{
        sourceAction: import('@/scm/comparisons/readPullRequestComparisonPage').PullRequestComparisonSourceAction;
        readPage: import('@/scm/comparisons/readPullRequestComparisonPage').ReadPullRequestComparisonPage;
    }>;
}>;

/** Content-free, host-owned operation observations; never part of an RPC DTO. */
export type RpcOperationDiagnostics = Readonly<{
    failedPhase?: string;
    causeCode?: string;
    phaseDurationsMs: Readonly<Record<string, number>>;
    phaseTimingsMs: readonly Readonly<{ phase: string; startedAtMs: number; finishedAtMs: number; durationMs: number }>[];
}>;

export type RpcHandlerContext = Readonly<{
    workflowProjectFilesCopyAdmission?: SocketRpcWorkflowProjectFilesCopyAdmissionV1;
    /** Established only by the authenticated Home RPC ingress. */
    authenticatedHomeSocket?: true;
    /** Acting Account admitted by Home for this Session write. */
    actingAccountId?: SocketRpcRequestPayload['actingAccountId'];
    /** Home admitted this model transition as a shared Session write. */
    sharedSessionModelRequester?: true;
    /** Private data opened after the signed retained-copy route was admitted. */
    retainedCheckoutTeardown?: Readonly<{ data: import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1').RetainedCheckoutTeardownDataV1 | null }>;
    /** The installed ingress retained a claimed host Workflow's Account custody for this exact typed operation. */
    admittedHostWorkflowRequester?: ActionExecutorContext['admittedHostWorkflowRequester'];
    /** Requester selected by receiving admission. SCM member placement uses that requester's child. */
    directWorkspaceRequester?: Exclude<import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostRequesterExecutionIdentity, { kind: 'unknown' }>
        & Readonly<{ scmPlacement?: 'member' }>;
    /** The owner's share record doesn't name this person: only the owner of the asked operation may answer them. Never a role. */
    ownerShareUnlisted?: true;
    /** Exact host capture returned by Machine admission; never parsed from a request. */
    workspaceSyncPrivateExecution?: import('@/workspaces/sync/workspaceSyncHandoffAdapter').RetainedWorkspaceSyncPrivateExecution;
    /** This installation's accepted row for the active scoped Project copy. */
    projectOpenCopyTarget?: import('@happier-dev/protocol/workspaces/workspaceRefV1').MachineWorkspaceRefV1;
    /** Content codec admitted for this exact call (its reply uses it); absent when no material was admitted. */
    contentMode?: 'plain' | 'e2ee';
    /** Established only by the authenticated loopback RPC ingress. */
    verifiedLocalPeer?: true;
    /** Exact Session content admitted by authenticated Home ingress, retained by its Browser stream. */
    sessionBrowserContent?: import('@/api/machine/machineStoredContent').MachineContentCodec;
    reportOperationDiagnostics?: (diagnostics: RpcOperationDiagnostics) => void;
    /** Receiving Action adapter's effect target; activity only, never admission authority. */
    reportSessionEffect?: (effect: Readonly<{ sessionId: string; actionId: string }>) => void;
    /** Exact present-person decision admitted by the installed Session transport owner. */
    requesterApprovalDecision?: ActionExecutorContext['requesterApprovalDecision'];
    /** Native executor bound to the retained Session sign-in by authenticated Home ingress. */
    requesterApprovalExecutor?: import('@/rpc/handlers/_actionDispatchAdapter').RpcActionExecutor;
    /** The bound Session Action host opens the exact Channels route for an answer consent proposal. */
    readPlanTrackerDestination?: (
        destination: import('@happier-dev/protocol/tasks/entryRefV1').TriageTaskCreationDestinationV1,
        signal: AbortSignal,
    ) => Promise<'taskSourceUnavailable' | null>;
    readAnswerConsentProposal?: (
        proposal: import('@happier-dev/protocol/sessions/permissions/questionV1').SessionAnswerConsentProposalInputV1,
        signal: AbortSignal,
    ) => Promise<import('@happier-dev/protocol/sessions/permissions/questionV1').SessionAnswerConsentProposalV1 | null>;
    signal: AbortSignal;
    /** The issuing App's live Handoff request: it commits the captured endpoint pair and returns the settled selection. */
    settleHandoffWorkspaceEndpoints?: (handback: import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas').SessionHandoffWorkspaceEndpointsHandbackV1)
        => Promise<import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas').SessionHandoffWorkspaceEndpointsSettledV1>;
    bindActionContinuation?: (content: SocketRpcContent) => (value: unknown) => Promise<unknown>;
    sendHandoffRecapFrame?: (frame: unknown) => Promise<unknown>;
    /** Host receipt time, so a domain budget includes request admission/decryption. */
    requestStartedAtMs?: number;
    /** Full receipt-anchored work deadline; operation owners govern terminal reply waiting. */
    deadlineAtMs?: number;
    /** Content-free host diagnostics only; this does not grant or change admission. */
    reportAdmissionDenial?: (predicate: RpcAdmissionPredicate) => void;
    /** Host-admitted private ordinary Session bootstrap, never a public Action field. */
    requesterSessionBootstrap?: AdmittedRequesterSessionBootstrap;
    /** The resolved runtime around that bootstrap: a Session started with it keeps it after this call. */
    requesterSessionRuntimeContext?: RequesterSessionRuntimeContext;
    /** The requester's own Session that runs on this Machine without their sign-in, for reading its Services; never transported. */
    ownSessionReadId?: string;
    /** The folder their own Session has on this Machine, as Home keeps it, for one that no longer runs here; never transported. */
    readOwnSessionFolder?: () => Promise<string | null>;
    /** The Session this requester started and is stopping, matched by the daemon without their sign-in; never transported. */
    admittedStopSessionId?: string;
    /** This daemon's Machine is encrypted and the caller proved no key: the request says nothing the Home doesn't know. */
    withoutMachineKey?: true;
    /** Daemon-observed executable facts, supplied only to the private requester effect pipe. */
    capabilitySessionFactories?: import('@/agent/catalog/runtimeEntry').AgentSessionFactoryObservations;
    /** Host-owned admission immediately before physical launch; never transported. */
    beforeSessionRunnerLaunch?: SpawnSessionOptions['beforeSessionRunnerLaunch'];
    /** Verified server ingress authority; never read from decrypted caller input. */
    callerAuthority?: ActionExecutorContext['authority'];
    /** Validated Home stamp from the Session caller's currently hosting Machine. */
    sessionActionOrigin?: SessionActionRpcOriginV1;
    /** Validated server ingress constraints, never decrypted caller input. */
    callerInputConstraints?: CallerInputConstraintsV1;
    /** Home transport proof bound before decryption; signed token is verified by downstream admission. */
    callerInputAuthorization?: ExternalActionExecutionAuthorizationV1;
    /** Local, admitted Session Copy once projection. Never read from an RPC argument. */
    sessionCopyScope?: import('@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1').SessionStartCopySourceV1;
    /** Strict exact Project envelope, retained only after current Root admission. */
    originalActionEnvelope?: import('@happier-dev/protocol/actions/externalActionApi').ExternalActionRequestEnvelope;
    /** Home-retained original installed chosen-child packet for closed Project SOURCE. */
    workspaceSyncSourceExecution?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceExecutionV1;
    /** Exact Deploy child admitted through the authenticated Home's source-installation proof. */
    homeVerifiedDeploymentChild?: import('@happier-dev/protocol/deployments/deploymentChildRpcV1').DeploymentChildRpcV1;
    /** Validated transport correlation; authenticated relays replace caller values before dispatch. */
    transportRequestId?: string;
    sendHostResourceWatchFrame?: (frame: unknown) => Promise<unknown>;
    sendAgentInstallJobUpdate?: (update: import('@happier-dev/protocol/daemon/agent-install-jobs').AgentInstallJobUpdate) => Promise<unknown>;
    sendModelInventoryUpdate?: (update: import('@happier-dev/protocol/daemon/voiceInference').DaemonInferenceModelInventoryUpdate) => Promise<unknown>;
    sendProviderReadUpdate?: (value: unknown) => Promise<void>;
    sendPoolSelectionResult?: (result: import('@happier-dev/protocol/connect/connectedServicePoolSelection').ConnectedServicePoolSelectionBatchResultV1) => Promise<unknown>;
    followHostResource?: Pick<Parameters<import('@/plugins/runtime/invocation/services/uiResourceWatch').PluginUiResourceWatchOwner['followHost']>[0],
        'onOpen' | 'onEvent'>;
    /** Home-stamped request identity for an admitted Project Open operation. */
    projectOpenRequestId?: string;
    operationPresentationRequestId?: string;
    /**
     * Server-derived transport context. It is absent for local invocation so
     * an in-process caller cannot synthesize authenticated account authority.
     */
    authorization?: SocketRpcAuthorizationContext;
    /** Current Home-stamped actor and exact Machine installation, independently of Session authority. */
    machineAdmission?: SocketRpcMachineAdmissionContextV1;
    /** Home-validated physical SOURCE routing retaining the original child authority. */
    workspaceSyncSourceRouting?: WorkspaceSyncSourceRoutingV1;
    /** Home-validated physical TARGET routing retaining the original admitted child authority. */
    workspaceSyncTargetRouting?: WorkspaceSyncTargetRoutingV1;
    /** Home-validated original SOURCE root and exact physical writer-to-target custody. */
    workspaceSyncSourceWriterTargetRouting?: WorkspaceSyncSourceWriterTargetRoutingV1;
    /** Home-validated installed seed request retaining the original SOURCE actor and Target prepare. */
    workspaceSyncSeedRouting?: WorkspaceSyncSeedRoutingV1;
    /** Host-bound lifetime of the admitted request; checks local cancellation, never caller input. */
    verifyMachineAdmissionCurrent?: () => Promise<boolean>;
    localActionContext?: RpcLocalActionContext;
    /** Account rows for an exact managed Session Project-files child admitted by the installed Open receiver. */
    sessionProjectOpenRows?: Extract<import('@/workspaces/projectAccountRows').ProjectAccountRowsInput, { credentials: import('@/persistence').StoredCredentials }>;
    /** Exact active common-issuer context; host-only and never accepted from RPC DTOs. */
    reviewedChildActionContext?: ActionExecutorContext;
}>;

export type RpcHandler<TRequest = any, TResponse = any> = (
    data: TRequest,
    context?: RpcHandlerContext,
) => TResponse | Promise<TResponse>;

export type RpcHandlerRegistrar = Readonly<{
    registerHandler: <TRequest = any, TResponse = any>(
        method: string,
        handler: RpcHandler<TRequest, TResponse>,
    ) => void;
}>;

export type RpcHandlerInvoker = Readonly<{
    invokeLocal: (method: string, params: unknown, options?: Readonly<{
        signal?: AbortSignal;
        localActionContext?: RpcLocalActionContext;
        rpcContext?: Pick<RpcHandlerContext, 'callerAuthority' | 'sessionActionOrigin' | 'readAnswerConsentProposal' | 'readPlanTrackerDestination'>;
        /** Only the signed peer-grant admission may supply this host-side context. */
        verifiedPeerAuthority?: 'present_user' | 'account_automation';
    }>) => Promise<unknown>;
}>;

export type RpcHandlerManagerLike = RpcHandlerRegistrar & RpcHandlerInvoker;

/**
 * Map of method names to their handlers
 */
export type RpcHandlerMap = Map<string, RpcHandler>;

export type RpcRequest = SocketRpcRequestPayload;

/** Held with the Run start methods while a computer replaces its Session runner. */
export const EXECUTION_RUN_PENDING_INPUT_ADMISSION = "execution-run-pending-input";
export const SESSION_PENDING_INPUT_ADMISSION = "session-pending-input";

/** Host-private labels, never arbitrary error text or a transported field. */
export const RPC_ADMISSION_PREDICATES = [
    'machine_admission', 'machine_target', 'machine_home', 'machine_actor', 'machine_role',
    'machine_custodian', 'machine_installation', 'machine_request_target', 'machine_scope',
    'machine_currentness', 'machine_authority_currentness', 'request_cancelled',
    'requester_authority_unavailable', 'session_requester_unavailable', 'requester_workspace_placement',
    'session_authorization', 'session_action_origin', 'session_target', 'authorization_unavailable',
    'discussion_approval', 'discussion_reply_custody', 'discussion_reply_result', 'discussion_publication',
    'prepared_transfer_phase',
] as const;
export type RpcAdmissionPredicate = (typeof RPC_ADMISSION_PREDICATES)[number];

export type RpcAuthorizationResult =
    | Readonly<{ ok: true; workspaceSyncPrivateExecution?: RpcHandlerContext['workspaceSyncPrivateExecution']; admittedHostWorkflowRequester?: ActionExecutorContext['admittedHostWorkflowRequester'];
        machineAdmission?: RpcHandlerContext['machineAdmission'];
        directWorkspaceRequester?: RpcHandlerContext['directWorkspaceRequester'];
        ownerShareUnlisted?: true;
        localSessionAuthorization?: Extract<SocketRpcAuthorizationContext, { kind: 'session.write' }> }>
    | Readonly<{ ok: false; error: string; errorCode?: string; admissionPredicate?: RpcAdmissionPredicate;
        failureCause?: import('@happier-dev/protocol/actions/actionExecutionResult').ActionFailureCauseV1 }>;

export type RpcHandlerActiveExecution = Readonly<{
    method: string;
    activeForMs: number;
    sessionEffect?: Readonly<{ sessionId: string; actionId: string }>;
}>;

/**
 * RPC response callback
 */
export type RpcResponseCallback = (response: unknown) => void;

/**
 * Configuration for RPC handler manager
 */
type RpcHandlerCommonConfig = {
    scopePrefix: string;
    /** Installed receiving lifecycle, never a caller-selected RPC parameter. */
    scopeKind?: 'session';
    /** Actual local runtime Machine, independently of Session metadata. */
    localMachineId?: string | null;
    /** Opens the owner Session's existing codec and any retained execution context after live Home admission. */
    resolveSessionDecisionContext?: (input: Readonly<{
        authorization: import('@happier-dev/protocol/socketRpc').SocketRpcSessionPermissionRespondAuthorizationContext;
        signal: AbortSignal;
    }>) => Promise<Readonly<{
        content: import('@happier-dev/sync-client').SocketRpcContent;
        isCurrent: () => Promise<boolean>;
        executor?: RpcHandlerContext['requesterApprovalExecutor'];
        release?: () => Promise<void>;
    }> | Readonly<{ errorCode: 'session_not_running' }> | null>;
    /** Select the existing Session key once for this Home-admitted Browser call. */
    resolveSessionBrowserContent?: (input: Readonly<{
        authorization: import('@happier-dev/protocol/socketRpc').SocketRpcSessionBrowserAuthorizationContext;
        signal: AbortSignal;
    }>) => Promise<import('@/api/machine/machineStoredContent').MachineContentCodec
        | Readonly<{ errorCode: 'session_not_running' }> | null>;
    authorizeRequest?: (request: Readonly<{
        method: string;
        params: unknown;
        callerAuthority?: ActionExecutorContext['authority'];
        sessionActionOrigin?: SessionActionRpcOriginV1;
        /** Existing in-process provenance, never parsed from transported RPC input. */
        localActionContext?: RpcLocalActionContext;
        inheritedLocalActionContext?: RpcLocalActionContext;
        requesterSessionBootstrap?: AdmittedRequesterSessionBootstrap;
        authorization?: SocketRpcAuthorizationContext;
        transportResponseEnvelopeVersion?: 1;
        machineAdmission?: SocketRpcMachineAdmissionContextV1;
        /** Host-private admitted Session wake lifetime; never read from RPC input. */
        verifyMachineAdmissionCurrent?: () => Promise<boolean>;
        /** Home-only physical receiver fact; authorizer verifies provenance and exact tuple. */
        receivingMachineAdmission?: SocketRpcMachineAdmissionContextV1;
        workspaceSyncSourceRouting?: WorkspaceSyncSourceRoutingV1;
        workspaceSyncSourceExecution?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceExecutionV1;
        workspaceSyncTargetRouting?: WorkspaceSyncTargetRoutingV1;
        workspaceSyncSourceWriterTargetRouting?: WorkspaceSyncSourceWriterTargetRoutingV1;
        workspaceSyncSeedRouting?: WorkspaceSyncSeedRoutingV1;
        /** Whole original SOURCE root, independently verified by Home before retention. */
        callerInputAuthorization?: ExternalActionExecutionAuthorizationV1;
        signal?: AbortSignal;
    }>, source?: 'authenticated_home_socket') => RpcAuthorizationResult | Promise<RpcAuthorizationResult>;
    resolveProjectOpenCopyTarget?: (authorization: ExternalActionExecutionAuthorizationV1) => RpcHandlerContext['projectOpenCopyTarget'];
    /** Installation-private custody, opened only after the Home transport admission above. */
    prepareRequesterAccountContext?: import('@/daemon/externalActions/executeExternalAction').PrepareExternalActionRequesterAccountContext;
    /** The protected Session launch whose Account facts are served by its daemon. */
    protectedSessionRequester?: Readonly<{ accountId: string; homeServerIdentityId: string }>;
    /** The actual receiving Machine's incumbent V2 envelope key owner; never a relay's Account material. */
    resolveExternalActionEncryption?: import('@/daemon/externalActions/executeExternalAction').ResolveExternalActionEncryption;
    projectTransportAcknowledgement?: (request: Readonly<{
        method: string;
        params: unknown;
        result: unknown;
        authorization?: SocketRpcAuthorizationContext;
    }>) => SocketRpcTransportAcknowledgementV1 | null;
    logger?: (message: string, data?: unknown) => void;
    onRegistrationError?: (error: unknown) => void;
    onRegistrationAcknowledged?: (method: string) => void;
    /** Unprefixed handler identity, after installation or an active transport receipt. */
    onHandlerAvailabilityChanged?: (method: string) => void;
    nowMs?: () => number;
};

export type RpcHandlerConfig = RpcHandlerCommonConfig & (
    | Readonly<{
        encryptionMode: 'plain';
        /**
         * Retained only so older internal callers can migrate without a flag-day.
         * Plain transport never reads either value and keyless callers omit them.
         */
        encryptionKey?: Uint8Array;
        encryptionVariant?: 'legacy' | 'dataKey';
    }>
    | Readonly<{
        encryptionMode?: 'e2ee';
        encryptionKey: Uint8Array;
        encryptionVariant: 'legacy' | 'dataKey';
    }>
);

/**
 * Result of RPC handler execution
 */
export type RpcHandlerResult<T = any> =
    | { success: true; data: T }
    | { success: false; error: string };
