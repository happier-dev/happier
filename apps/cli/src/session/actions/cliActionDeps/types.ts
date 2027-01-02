import type { RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { RpcLocalActionContext } from '@/api/rpc/types';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { ActionExecuteResult, ActionExecutorContext } from '@happier-dev/protocol';
import type { UsageLimitContinuationResult } from '@/daemon/connectedServices/continuation/continueSessionAfterUsageLimitReset';
import type { BoundSessionAgentStartPolicyV1 } from '@/daemon/sessionEncryption/requesterAgentStartPolicy';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { SessionWorkerReportV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { createCliProviderActionExecuteV1 } from './createCliProviderActionDeps';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import type { SessionActionRpcOriginV1 } from '@happier-dev/protocol/socketRpc';
import type { ResolvedRolesSnapshotV1, RoleEngineV1, PluginRoleContributionV1, SessionUsageLimitRecoveryV1, ActionExecutorDeps, PersistedBackendTargetRefV2, SessionCreationTargetPreparationRequestV1, SessionCreationTargetPreparationResultV1 } from '@happier-dev/protocol';
import type { SessionSkillReadItemV1 } from '@happier-dev/protocol/prompts/library/skills/skillReadV1';
import type { AdmittedRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { RoleWorkspaceWritesPolicyPreparer } from '../roleActions';
import type { RoleSourceReader } from '@/session/roles/roleSources';
import type { StoredCredentials } from '@/persistence';
import type { AccountSettings } from '@happier-dev/protocol';
import type { ConnectedServiceAccountEncryptionMode } from '@/api/client/connectedServiceCredentialApi';
import type { ConnectedAccountAuthenticationActionPorts } from '@/plugins/runtime/connectedAccounts/authenticationHost';
import type { CreateSpawnedSessionParams, DirectSpawnedSessionTransport } from '@/session/services/createSpawnedSession';
import type { ResolveSpawnConnectedServicesTeamResourceCatalog } from '@/session/services/spawnConnectedServicesDefaults';
import type { createDiscussionActionDeps, SignedSessionDiscussions } from '@/discussions/discussionActionDeps';
import type { ExternalActionHomeBinding } from '@/api/externalActionExecutionAuthorization';
import type { ComposerAttachmentSendPreparationRegistryV1 } from '@/session/composer/prepareComposerAttachmentDraftsForSendV1';
import type { sendSessionMessage } from '@/session/services/sendSessionMessage';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { OwnSessionHere } from '@/daemon/spawn/resolveRestrictedDaemonSessionAttach';
import type { SessionMetadataCryptoContext, SessionTransportEncryptionMaterial } from '@/session/transport/encryption/sessionEncryptionContext';
import type { DaemonPluginChangeService } from '@/plugins/daemon/changeService';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import type { ResolveAutomationEventAdoptedDefinitionSetV1 } from '@/plugins/runtime/automations/automationEventActionExecutor';
import type { RevalidatePluginActionCallerOccurrence, RevalidatePluginActionCallerMaterialization } from '@/plugins/runtime/invocation/services/actionCaller';
import type { ExternalSessionPluginAdmissionOwner } from '../externalSessions/pluginExternalSessionAdmissionOwner';
import type { dispatchActivityNotificationAsync } from '@/notifications/activity/dispatchActivityNotification';
import type { RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import type { SessionRoleContext } from '@/session/roles/sessionRoleContext';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
export type ResumeInactiveSessionWhenUsageLimitReady = (input: Readonly<{
  sessionId: string;
  rawSession: RawSessionRecord;
  metadata: Record<string, unknown>;
  readiness?: 'provider_ready';
  /** The Session's own Account when it is not the installed one. */
  account?: Readonly<{ credentials: StoredCredentials; settings: AccountSettings }>;
}>) => Promise<boolean | UsageLimitContinuationResult>;

export type ScheduleInactiveSessionUsageLimitRecoveryCheck = (input: Readonly<{
  sessionId: string;
  recovery: SessionUsageLimitRecoveryV1;
  previousFingerprint?: string;
  /** Ask once now when the limit names no reset time, as a live runner does for its own wait. */
  probeIfUnscheduled?: boolean;
  runCheckNow: () => Promise<unknown>;
}>) => Promise<void> | void;

export type CancelInactiveSessionUsageLimitRecoveryCheck = (input: Readonly<{
  sessionId: string;
  issueFingerprint: string;
  armedAtMs: number;
  runtimeAuthRecoveryAttemptId?: string;
  acceptedCancellation?: SessionUsageLimitRecoveryV1;
}>) => Promise<void> | void;

/**
 * Reads the current record from the inactive usage-limit recovery lifecycle owner so an
 * in-flight readiness probe can be fenced against a cancellation, exhaustion or replacement
 * that landed while it was running.
 */
export type ReadInactiveSessionUsageLimitRecovery = (input: Readonly<{
  sessionId: string;
}>) => SessionUsageLimitRecoveryV1 | null;

export type CancelConnectedServiceRuntimeAuthRecovery = (input: Readonly<{
  sessionId: string;
  attemptId: string;
}>) => Promise<unknown> | unknown;

export type RetryTemporaryThrottleNow = (input: Readonly<{
  sessionId: string;
}>) => Promise<unknown> | unknown;

/**
 * Host-private exact-daemon path used only after the public V2 Action owner
 * has admitted an already server-stamped request. It replaces transport, not
 * Session creation policy, normalization, or lifecycle ownership.
 */
export type SessionSpawnDirectTargetTransport = Readonly<{
  machineId: string;
  admitMultiProviderPoolLaunchRoute?: import('@/session/creation/admitMultiProviderPoolLaunchRoute').AdmitMultiProviderPoolLaunchRoute;
  readMachineMetadataSnapshot?: () => import('@happier-dev/protocol/machines/machineMetadataFieldV1').MachineMetadataFieldReadV1;
  prepare: (
    request: SessionCreationTargetPreparationRequestV1,
    options?: Readonly<{ signal?: AbortSignal }>,
  ) => Promise<SessionCreationTargetPreparationResultV1>;
  spawnedSession: DirectSpawnedSessionTransport;
}>;

/** Host-private consumption of Machine isolation or an already bound authored preset. */
export type AcquireSessionIsolationSandbox = (request: Readonly<{
  executeSessionIsolationAcquire: NonNullable<Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0]['executeSessionIsolationAcquire']>;
  parent: Readonly<{
    actionId: typeof import('@happier-dev/protocol/actions/actionIds').SESSION_SPAWN_NEW_ACTION_ID_V1;
    input: import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2').SessionSpawnNewInputV2;
  }>;
  projectFiles?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1;
  /** Finalize native intent from the qualified preset before admission or provision. */
  resolveNativeSandbox?: (sandboxTypeSupportsNativeSandbox: boolean) => 'on' | 'off' | undefined;
  context: ActionExecutorContext;
  signal?: AbortSignal;
}> & (Readonly<{
  configuredSandbox: import('@happier-dev/protocol/machines/machineIsolationV1').MachineIsolationPolicyV1['configuredSandboxes'][string];
  lifecycle: 'fresh' | 'shared-kept';
}> | Readonly<{
  /** Canonical fresh-placement preparation already selected this exact controller. */
  acquisition: Extract<import('@happier-dev/protocol/machines/managed/actionsV1').ManagedAcquireInputV1,
    { selection: { kind: 'preset' } }>;
  enrolledSession?: Readonly<{
    input: import('@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2').SessionSpawnNewInputV2;
    tag: import('@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1').SessionCreationTagV1;
    /** The approved request that this start carries out. */
    approvedAsk?: NonNullable<ActionExecutorContext['externalRequesterPolicy']>['approvedAsk'];
  }>;
}>)) => Promise<Readonly<{
  managedCreation: import('@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1').SessionManagedCreationV1;
  sandboxTypeSupportsNativeSandbox: boolean;
  projectFiles?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1;
  nativeSandbox?: 'on' | 'off';
  sessionResult?: never;
}> | Readonly<{
  sessionResult: import('@happier-dev/protocol/actions/actionExecutionResult').ActionExecuteResult;
}>>;

export type SessionIsolationSandboxAcquisition = AcquireSessionIsolationSandbox & Readonly<{
  preparePresetPlacement?: (request: Readonly<{
    acquisition: Extract<import('@happier-dev/protocol/machines/managed/actionsV1').ManagedAcquireInputV1,
      { selection: { kind: 'preset' } }>;
    binding: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>['binding'];
    requireAccountAuthorship: boolean;
    signal?: AbortSignal;
  }>) => Promise<NonNullable<ActionExecutorContext['sessionCreationPresetPlacement']>>;
}>;

/** The daemon's already authenticated Machine socket; never the Account user socket. */
export type SessionActionRpcTransport = (request: Readonly<{
  sessionId: string;
  method: string;
  input: unknown;
  content: import('@happier-dev/sync-client').SocketRpcContent;
  signal?: AbortSignal;
}> & (Readonly<{ origin: SessionActionRpcOriginV1; executionAuthorization?: never }>
  | Readonly<{ origin?: never; executionAuthorization: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']> }>)) => Promise<unknown>;

/** One Machine's own setup plan, answered natively on that Machine. */
export type CliReceivingMachineSetupPlan = Readonly<{ machineId: string; plan: NonNullable<ActionExecutorDeps['machineSetupPlan']> }>;

export type MachineServiceActionDirectTargetInvocation = Parameters<NonNullable<ActionExecutorDeps['machineServiceAction']>>[0] & Readonly<{
  /** Captured requester read fact; never a serialized Action operand. */
  canReadEnvironments(environmentIds: readonly string[]): Promise<ReadonlySet<string>>;
  admitEnvironmentWatch?: (environmentIds: readonly string[]) => Promise<ReadonlySet<string>>;
  observeEnvironmentAccessChanges: (listener: Parameters<import('@/deployments/createCliDeploymentActionDeps').CliDeploymentEnvironmentAccessObserve>[2]) => ReturnType<import('@/deployments/createCliDeploymentActionDeps').CliDeploymentEnvironmentAccessObserve>;
  requesterAccountId: string | null;
}>;

export type MachineActionDirectTargetTransport = Readonly<{
  machineId: string;
  /** Private transport bound to an admitted Workflow Run. */
  workflowRunId?: string;
  /** Whether the exact approval replay already opened this Run and Action's requester. */
  hasWorkflowApprovalRequester?: (context: Pick<ActionExecutorContext, 'executionRunWorkflowRunId' | 'actionRequestId'>) => boolean;
  /** The installed custodian runs cleanup and Home deletion under the original operation. */
  sessionDelete?: (request: import('@/daemon/sessions/sessionDeleteAction').NativeSessionDeleteRequest) => Promise<unknown>;
  /** Exact receiving daemon's native setup leaf; composition stays at the Action owner. */
  machineSetupApply?: NonNullable<ActionExecutorDeps['machineSetupApply']>;
  /** Exact receiving daemon's declared-removal leaf. */
  machineSetupRemove?: NonNullable<ActionExecutorDeps['machineSetupRemove']>;
  machineSetupUpdatesApply?: NonNullable<ActionExecutorDeps['machineSetupUpdatesApply']>;
  /** Keeps the accounts and own Agents a guest's device sent with a Run start for the Runs of that guest's own Session. */
  keepRunSignIns?: (sessionId: string, requesterAccountId: string,
    signIns: import('@happier-dev/protocol/workflows/workflowRunSignInsV1').WorkflowRunSignInsV1) => void;
  /** This computer's own Account as the requester of a background Run it starts itself. Null when it can't be prepared. */
  acquireInstalledRequester?: (admission: NonNullable<ActionExecutorContext['machineAdmission']>) => Promise<Readonly<{
    bootstrap: import('@/daemon/sessionEncryption/requesterSessionCredentials').AdmittedRequesterSessionBootstrap;
    release(): Promise<void>;
  }> | null>;
  /** Same installed requester credential preparer used by SCM RPC and Project Open. */
  prepareRequesterCredentials?: Parameters<typeof import('@/scm/accountScope').runWithScmRequesterCredentials>[0]['prepare'];
  /** Only the installed registered owner consumes an already Home-admitted Project root. */
  openProject?: NonNullable<ActionExecutorDeps['projectsOpen']>;
  openSessionCopy?: (input: import('@happier-dev/protocol/projects/openProjectV1').OpenProjectInputV1,
    context: ActionExecutorContext, scope: import('@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1').SessionStartCopySourceV1) =>
    Promise<import('@happier-dev/protocol/projects/openProjectV1').OpenProjectResultV1>;
  workspaceSyncPreflightTarget?: NonNullable<import('@/api/machine/rpcHandlers.workspaceSync').MachineWorkspaceSyncRpcService['preflightRelationshipTarget']>;
  /** Exact installed service owner; never re-enter its receiving Machine RPC dispatcher. */
  machineServiceAction?: (request: MachineServiceActionDirectTargetInvocation) => ReturnType<NonNullable<ActionExecutorDeps['machineServiceAction']>>;
  /** Same receiving daemon lifecycle owner; never recursively invoke Machine RPC. */
  machineReboot?: (request: import('@/daemon/lifecycle/machineReboot').MachineRebootDirectTargetInvocation) => Promise<unknown>;
  invoke: (
    method: string,
    request: unknown,
    options?: Readonly<{
      signal?: AbortSignal;
      executionRunPermissionRequestStore?: unknown;
      executionRunWorkflowObservationSink?: unknown;
      executionRunWorkflowRunId?: string;
      executionRunWorkflowScope?: RpcLocalActionContext['executionRunWorkflowScope'];
      localActionContext?: RpcLocalActionContext;
      /** Existing admitted requester custody; never serialized in Machine RPC input. */
      rpcContext?: NonNullable<Parameters<RpcHandlerManager['invokeLocal']>[2]>['rpcContext'];
      /** Exact native effect already admitted by the receiving Action owner. */
      admissionResult?: NonNullable<Parameters<RpcHandlerManager['invokeLocal']>[2]>['admissionResult'];
    }>,
  ) => Promise<unknown>;
}>;

export type CurrentMachineControlIdentity = Readonly<{
  machineId: string | null;
  custodianAccountId?: string;
  host: string | null;
  homeDir: string | null;
}>;

export type PendingAgentRequestKind = 'permission' | 'user_action';

/**
 * The Action-executor dependency contract owns the V2-only capability
 * requirement; this transport only consumes it, so it is read back from that
 * declaration instead of being restated here.
 */
export type ExecutionRunProtocolV2Requirement = Parameters<
  NonNullable<ActionExecutorDeps['executionRunCheckProtocolV2']>
>[1];

/**
 * An exact Action Home is one target: its server id and its base URL are bound
 * together or not at all. The Home-bound dependency owners already refuse a
 * half-bound target, so callers express the same pair here instead of letting
 * one half reach an owner that would fall back to the configured active Home.
 */
export type CliActionExactHomeTarget =
  | Readonly<{ serverId?: undefined; serverHttpBaseUrl?: undefined }>
  | Readonly<{ serverId: string; serverHttpBaseUrl: string }>;
export type CliActionDepsParams = Readonly<{
  /** The terminal's one-line Session list has no resume-status column. */
  includeSessionListResumeStatus?: boolean;
  /** Workspace fixed by the host at Run admission, never by the report. */
  admittedRunWorkspace?: Readonly<{ runId: string; directory: string; ownRunRunsAsMember?: true }>;
  token: string;
  /** The installed sign-in behind a call that holds no keys. It seals a held Action for its person, and makes the
   * Session a proven limited API token may start. */
  installedCredentials?: StoredCredentials;
  includeInheritedHistory?: true;
  /** The CLI presents this exact foreign Workflow Start; its signed owner retains the effect. */
  requesterWorkflowStart?: Readonly<{
    disclosure: ReturnType<typeof import('@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1').projectRequesterSessionCredentialDisclosure>
      & Readonly<{ effectiveAccessClass: import('@happier-dev/protocol/machines/machineAccessV1').MachineAccessClassV1 | undefined }>;
    execute: (request: Readonly<{ input: unknown; context: ActionExecutorContext }>) => Promise<ActionExecuteResult>;
  }>;
  /** The requester reviews the wake, and its signed controller owns the effect. */
  reviewManagedExecForRemoteDispatch?: true;
  /** Host-local read capability for the existing Workflow family. */
  /** The active claimed Run's reader for the Action host's own invocation-scope reads. */
  pressedWorkflowRunReadCustody?: Pick<import('@happier-dev/protocol').WorkflowAccountRunActionDeps, 'storage' | 'resolveEncryption'>
    & Readonly<{ runId: string; accountId: string }>;
  readWorkflowApprovalRunCredentials?: (context: Pick<ActionExecutorContext, 'executionRunWorkflowRunId' | 'actionRequestId'>) => StoredCredentials | undefined;
  registerWorkflowTriggerList?: (list: import('../workflowFamily').CliWorkflowTriggerList) => void;
  /** This computer saves its own person's triggers again by itself: such a save follows stricter rules than a person's. */
  automaticTriggerRenewal?: Readonly<{ accountId: string }>;
  /** Additional canonical owner (API token) of private exact-operation consent. */
  readApprovedOperation?: ActionExecutorDeps['readApprovedOperation'];
  /** Local delivery only; a host without a link consumer refuses creation before HTTP. */
  onPublicLinkIssued?: (link: import('@happier-dev/protocol').ArtifactPublicLinkIssuedV1) => void | Promise<void>;
  consumeArtifactSignedInLinkSecret?: (lookupId: string) => Promise<string | null>;
  onArtifactSignedInLinkOpened?: (opened: import('@happier-dev/protocol/actions/executor/artifactPublicLinkActions').ArtifactSignedInLinkOpenedV1) => void | Promise<void>;
  credentials?: StoredCredentials;
  restartSessionWithConnectedAccount?: ActionExecutorDeps['sessionRuntimeRefresh'];
  readOwnedMachine?: (machineId: string, options?: Readonly<{ signal?: AbortSignal }>) => Promise<import('@/api/types').Machine | null>;
  resolveTransitionConnectedServiceAdmission?: (params: Readonly<{
    sessionId: string;
    signal?: AbortSignal;
  }>) => Promise<import('@/session/agentTransition/sessionAgentTransitionCoordinator').SessionAgentTransitionParams['connectedServiceAdmission']>;
  /** Immutable Account mode from finite requester admission, including unavailable. */
  admittedAccountEncryptionMode?: ConnectedServiceAccountEncryptionMode;
  /** Shared by the preview and target lifecycle of one daemon decision. */
  decisionApprovalStore?: ReturnType<typeof import('../approvals/artifactStore').createCliApprovalsArtifactStore>;
  connectedAccountAuthenticationHost?: ConnectedAccountAuthenticationActionPorts;
  readHostedSessionMetadata?: import('../resolveCliActionCallerSession').ReadHostedSessionMetadata;
  admitRequesterArtifactCheckout?: import('@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission').FilesystemEffectAdmission['admitRequesterCheckout'];
  consumeConnectedServiceRecoveryCredit?: import('../connectedServiceActionDeps').ConsumeConnectedServiceActionRecoveryCredit;
  openTeamCredentialQuotaTunnel?: import('@/providers/broker/teamCredentialQuotaClient').TeamCredentialQuotaTunnelOpen;
  /** Daemon startup already owns this service; do not loop through its not-yet-open control transport. */
  pluginChangeService?: DaemonPluginChangeService;
  /** Canonical private-secret Action adapter supplied by the captured Account host. */
  personalSavedSecretActionExecute?: ActionExecutorDeps['personalSavedSecretActionExecute'];
  /** Standalone input choices use the authenticated built-in Action owner. */
  readAdmittedInputTypeOptions?: ActionExecutorDeps['readAdmittedInputTypeOptions'];
  /** Cold recipe read supplied only by the admitted receiving daemon. */
  machineRecipesRead?: ActionExecutorDeps['machineRecipesRead'];
  /** Currentness of this composition's already-captured credential. */
  isCredentialCurrent?: () => boolean | Promise<boolean>;
  requesterSessionBootstrap?: AdmittedRequesterSessionBootstrap;
  /** Private invocation custody, never a daemon Account snapshot or a fake Session. */
  savedSecretOperationContext?: SavedSecretOperationContextV1;
  /** Live Session Role admission shares its retained Account demand and holder. */
  getSessionRoleContext?: () => SessionRoleContext;
  /** Memory-only prompted Provider credential, promoted only by the admitted connection owner. */
  providerPreparedSavedSecret?: Parameters<typeof createCliProviderActionExecuteV1>[0]['preparedSavedSecret'];
  projectModelsForAccount?: Parameters<typeof createCliProviderActionExecuteV1>[0]['projectModelsForAccount'];
  executeProviderForAccount?: Parameters<typeof createCliProviderActionExecuteV1>[0]['executeProviderForAccount'];
  describeProviderForRequester?: Parameters<typeof createCliProviderActionExecuteV1>[0]['describeProviderForRequester'];
  /** This invocation uses only the admitted Describe projection, with no mounted Account role custody. */
  requesterProviderDescribe?: true;
  /** Installed exact-target Project producer; absent hosts retain Trust-only behavior. */
  projectAction?: ActionExecutorDeps['projectAction'];
  /** Receiving daemon's storage carrier and admitted target executor. */
  deploymentAction?: ActionExecutorDeps['deploymentAction'];
  deploymentTelemetrySet?: ActionExecutorDeps['deploymentTelemetrySet'];
  resolveEnvironmentApprovalScope?: ActionExecutorDeps['resolveEnvironmentApprovalScope'];
  prepareDeploymentAction?: ActionExecutorDeps['prepareDeploymentAction'];
  prepareDeploymentTeardown?: ActionExecutorDeps['prepareDeploymentTeardown'];
  prepareDeploymentEnvironmentCreate?: ActionExecutorDeps['prepareDeploymentEnvironmentCreate'];
  prepareHostReviewedChildren?: ActionExecutorDeps['prepareHostReviewedChildren'];
  /** Receiving daemon's exact admitted requester placement; never serialized. */
  readRequesterWorkspaceScope?: () => Promise<import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas').WorkspaceSyncRequesterAvailabilityV1>;
  deploymentPrepare?: ActionExecutorDeps['deploymentPrepare'];
  deploymentTemplateInstantiate?: ActionExecutorDeps['deploymentTemplateInstantiate'];
  deploymentMoveToRepository?: ActionExecutorDeps['deploymentMoveToRepository'];
  prepareDeploymentTemplateInstantiation?: ActionExecutorDeps['prepareDeploymentTemplateInstantiation'];
  /** Receiving daemon's target-local Activity Undo owner; clients retain exact Machine transport. */
  machineGuardAction?: ActionExecutorDeps['machineGuardAction'];
  /** Installed original Prepare operation; clients use selected-Machine ingress. */
  machinePresetPrepare?: ActionExecutorDeps['machinePresetPrepare'];
  machinePresetArchive?: ActionExecutorDeps['machinePresetArchive'];
  /** Machine-owned policy intersects the selected Session's confined SCM root. */
  scmFilesystemAccessPolicy?: FilesystemAccessPolicy;
  /** The serving daemon's policy for host-local SCM effects. */
  readScmAgentIsolation?: import('@/daemon/agentIsolation/agentIsolationLaunchPolicy').HostAgentIsolationLaunchContext['read'];
  /** The daemon binds its canonical local file owner; clients use exact Machine transport. */
  projectDefinitionAction?: ActionExecutorDeps['projectDefinitionAction'];
  /** Account row/policy ports share the family with exact-Machine status and retirement. */
  projectWorkerAccountAction?: ActionExecutorDeps['projectWorkerAction'];
  stageWorkStateMutation?: (mutation: import('@/api/session/client/transport/mutations/sessionClientDurableMutationTypes').DaemonWorkStateFieldMutation, options?: Readonly<{ signal?: AbortSignal }>) => Promise<import('@/api/session/client/transport/mutations/sessionClientDurableMutationTypes').DaemonWorkStateWriteResult | void>;
  stageSessionStateMutation?: (mutation: import('@/api/session/client/transport/mutations/sessionClientDurableMutationTypes').RegisteredSessionStateFieldMutationV1) => Promise<void>;
  postSessionUpdate?: (report: SessionWorkerReportV1, eventId?: string) => Promise<Readonly<{ persisted: boolean; localId?: string }>>;
  sessionId: string;
  /** Current authenticated receiver/source socket; no authored destination override. */
  sessionMessageReplyPublisher?: Pick<ApiSessionClient, 'sessionId' | 'mutateSessionMessageReply' | 'publishSessionMessageReply'>;
  /** For a Session on another person's computer without its person's sign-in: how it reaches Discussions, and the token of its own connection. */
  readSignedSession?: () => (SignedSessionDiscussions & Readonly<{ token: string }>) | undefined;
  /** Current Session publisher supplied by the admitted host; never a human HTTP fallback. */
  postAgentDiscussionMessage?: Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage'];
  postWorkflowDiscussionMessage?: Parameters<typeof createDiscussionActionDeps>[0]['postWorkflowMessage'];
  /** Exact live RPC owner for this bound Session; absent on Account/daemon action hosts. */
  invokeBoundSessionRpc?: (method: string, input: unknown, signal?: AbortSignal, origin?: SessionActionRpcOriginV1,
    authorityCeiling?: 'account_automation') => Promise<unknown>;
  /** One-use transport already resolved by this Goal RPC's admission owner. */
  initialSessionGoalTransport?: Extract<Awaited<ReturnType<typeof resolveSessionTransportContext>>, { ok: true }>;
  rawSession?: Readonly<{
    metadata?: unknown;
    metadataLayoutVersion?: unknown;
    path?: unknown;
    host?: unknown;
    machineId?: unknown;
    workDepth?: unknown;
    projectKey?: unknown;
  }> | null;
  getCurrentSessionBackendTarget?: (() => PersistedBackendTargetRefV2 | null | undefined) | null;
  getCurrentSessionMetadata?: () => Readonly<Record<string, unknown>> | null;
  /** Another person's Restricted Session reads itself with its own scoped proof; undefined for every other Session. */
  readRestrictedSessionDetail?: (signal?: AbortSignal) => Promise<Pick<
    import('@/session/transport/http/sessionsHttp').RawSessionRecord, 'id' | 'botPausedAt' | 'origin' | 'manager' | 'projectKey'
  > | null> | undefined;
  enterCurrentSessionPlan?: (modeId: string) => Promise<unknown>;
  getCurrentSessionProjectKey?: () => string | null | undefined;
  /** The choices of the current Session's Project, Team and Home, read with its own sign-in. */
  readCurrentSessionManagedDefaults?: () => Promise<import('@happier-dev/protocol/teams/managedDefaults').ManagedSessionDefaultsContext | undefined>;
  /** Current delivered plan of this runner; absent on a remote Account client. */
  getCurrentSessionSkillItems?: () => readonly SessionSkillReadItemV1[] | null;
  getCurrentAppliedChildSelection?: import('@/agent/runtime/bridges/executionRun/runtime/openInputs').ExecutionRunAppliedParentSelectionReader;
  /** Host-only Workflow birth default; does not establish a live origin baseline. */
  workflowStepRoleDefaultEngine?: RoleEngineV1;
  getCurrentSessionWorkDepth?: () => number | undefined;
  getAgentStartRunCaller?: () => import('../resolveCliAgentStartContextV1').AgentStartRunCallerBinding | null;
  getCurrentTurnWorkDepth?: (expectedTurnId?: string) => number | undefined;
  getCurrentResolvedRoles?: () => ResolvedRolesSnapshotV1;
  getCurrentWorkspaceWrites?: () => RoleWorkspaceWritesV1 | undefined;
  readRoleSources?: RoleSourceReader;
  readPluginRoles?: () => readonly PluginRoleContributionV1[];
  /** Already-admitted declarations from this host's current executable registry lease; never wakes a daemon. */
  readPluginVoiceProviders?: () => readonly Readonly<{
    identity: Readonly<{ pluginId: string; localId: string }>;
    definition: unknown;
  }>[];
  prepareWorkspaceWritesPolicy?: RoleWorkspaceWritesPolicyPreparer;
  happyHomeDir?: string;
  resolveAutomationEventAdoptedDefinitionSet?: ResolveAutomationEventAdoptedDefinitionSetV1;
  /** Installed publication transport; Account data and crypto still use `credentials`. */
  automationEventPublisher?: Readonly<{
    credentials: Pick<StoredCredentials, 'token'>;
    requesterOperation: NonNullable<import('@happier-dev/protocol/automations/event').AutomationEventActionHttpCallerV1['requesterOperation']>;
  }>;
  /** The host's server-verified Account id (a daemon's Machine connection owns it); never re-read per Action. */
  resolveAuthenticatedAccountId?: (signal?: AbortSignal) => Promise<string>;
  acquireAutomationEventObservationRegistry?: import('@/deployments/platformFailureNotices').PlatformFailureNoticeHost['acquirePluginRuntimeRegistryLease'];
  revalidatePluginActionCallerMaterialization?: RevalidatePluginActionCallerMaterialization;
  revalidatePluginActionCallerOccurrence?: RevalidatePluginActionCallerOccurrence;
  isUsageLimitRecoveryEnabled?: (() => Promise<boolean> | boolean) | null;
  externalSessionPluginAdmissionOwner?: ExternalSessionPluginAdmissionOwner;
  machineAdmissionTransport?: NonNullable<
    Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']
  >;
  sessionSpawnDirectTargetTransport?: SessionSpawnDirectTargetTransport;
  /** Original host-owned birth facts; placement and launch policy remain with the spawn owner. */
  sessionSpawnBirthContext?: Pick<CreateSpawnedSessionParams,
    'sessionCreationTag' | 'spawnNonce' | 'resumeOnly' | 'initialSessionRolesV1' | 'runtimeDescriptorV1'> & Readonly<{
      /** Portable Workflow null explicitly selects native authentication. */
      connectedServices?: null;
      /** Placement retained by the original accepted Workflow run. */
      sessionPlacement?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionPlacementSelectionV1;
      /** Effective private preset choice frozen by the accepted Workflow. */
      projectFiles?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1;
      /** The Workflow's admitted quiet choice for this managed helper birth. */
      quietReport?: NonNullable<NonNullable<ActionExecutorContext['sessionCreationDefaults']>['quietReport']>;
      /** The accepted Workflow's receiving Session setting, including legacy omission. */
      sessionMessageCollect?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['sessionMessageCollect'];
      startSettingsApplied?: NonNullable<ActionExecutorContext['sessionCreationDefaults']>['startSettingsApplied'];
      /** The original startup operation's admitted requester owns attached Automation credentials. */
      workflowRequesterCustody?: CliActionDepsParams['workflowRequesterCustody'];
      /** The original startup owner retains exact launch-retirement evidence. */
      projectCreationFailure?: (error: unknown) => import('@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1').SessionSpawnNewResultV1;
    }>;
  acquireSessionIsolationSandbox?: SessionIsolationSandboxAcquisition;
  copiedSessionStart?: Readonly<{
    requestId: string;
    copy: import('@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1').CopiedSessionStart;
  }>;
  /** Answers the sign-in of the computer that another person's computer makes for this admitted start. The result ends it. */
  followAdmittedStartSignIn?: (requestId: string, context: ActionExecutorContext) => () => void;
  acquireWorkflowPlacement?: ActionExecutorDeps['acquireWorkflowPlacement'];
  machineActionDirectTargetTransport?: MachineActionDirectTargetTransport;
  /** The receiving daemon's native setup plan for its own Machine. The combined setup owner
   * routes that Machine's targets here and every other target through the Machine transport. */
  receivingMachineSetupPlan?: CliReceivingMachineSetupPlan;
  /** Machine owning an installed runtime override; remote children retain Machine transport. */
  runtimeActionMachineId?: string;
  /** The CLI's explicit `--machine-id`; the one Machine an Account-owned read goes through when the host has no Session or daemon of its own. */
  explicitMachineId?: string;
  sessionActionRpcTransport?: SessionActionRpcTransport;
  /**
   * Read at dispatch time so the plugin runtime's declared Composer attachments
   * are reachable from the Session-input writer. It is absent for hosts that
   * run no plugin runtime, in which case a declared attachment is refused
   * rather than dropped.
   */
  resolveComposerAttachmentSendPreparation?: () => ComposerAttachmentSendPreparationRegistryV1 | null;
  /** Account runtimes qualify declarations locally and prepare through the target Session. */
  composerAttachmentPreparationTarget?: 'session';
  /** The Session host's authenticated Home identity, for records that name this Home by it instead of its profile id. */
  readServerIdentityId?: () => string | null | undefined;
  /** Reads the daemon's already-retained snapshot for this exact Home. */
  resolveServerFeaturesSnapshot?: (signal?: AbortSignal) =>
    | CliServerFeaturesSnapshot
    | undefined
    | Promise<CliServerFeaturesSnapshot | undefined>;
  /** Exact Home-bound policy/settings snapshot owned by the runtime constructor. */
  actionsSettingsProvider?: RuntimeActionSettingsProvider;
  /** Authenticated narrow policy for the constructor's exact origin Session. */
  readAgentStartPolicy?: (signal?: AbortSignal) => Promise<BoundSessionAgentStartPolicyV1 | null>;
  /** Existing Account workflow family owner, shared with notification link checks. */
  workflowAction?: ActionExecutorDeps['workflowAction'];
  /** Privately delivered requester credentials retained by the Machine custody owner. */
  workflowRequesterCustody?: import('@/daemon/workflows/requesterCustody').CliWorkflowRequesterCustody;
  /** Exact committed contributed-Action owner supplied by this host constructor. */
  invokeContributedAction?: ActionExecutorDeps['invokeContributedAction'];
  /** Current plugin notification owner from this host's executable registry lease. */
  resolvePluginNotifications?: () => Parameters<typeof dispatchActivityNotificationAsync>[0]['pluginNotifications'];
  resolveTeamCredentialResourceCatalog?: ResolveSpawnConnectedServicesTeamResourceCatalog;
  /**
   * Stored-content material this composition already holds for one exact
   * Session, for a host whose credentials carry no Account encryption material.
   * Passed straight to the Session-scoped Action owners that need it.
   */
  resolveExactSessionEncryptionMaterial?: (sessionId: string) => SessionTransportEncryptionMaterial | null;
  /** Another person's Agent here sends to another Session of that person: its key, when this computer runs that one too. The sender clears it. */
  openRequesterSessionHere?: (sessionId: string, signal?: AbortSignal) => Promise<OwnSessionHere | undefined>;
  /** Session bearer for content Actions only; never grants Account Artifact/settings authority. */
  sessionContentCredentials?: StoredCredentials;
  /** Existing daemon authority owner shared with coordinator effect currentness. */
  restoreManagedWorkflowWorkspaceSource?: (input: Omit<Parameters<typeof import('@/daemon/sessions/sessionTargetWorkspaces').ensureAcceptedManagedWorkspaceTarget>[0], 'openTarget'>) =>
    ReturnType<typeof import('@/daemon/sessions/sessionTargetWorkspaces').ensureAcceptedManagedWorkspaceTarget>;
  workflowHomeReadConnection?: import('@/api/client/retryHomeOperation').HomeReadConnection;
  reviewSettlementHome?: Readonly<{
    connection: import('@/api/client/retryHomeOperation').HomeReadConnection;
    signal: AbortSignal;
  }>;
  /** Who works is read from the caller's admitted context, also when an approval resumes the start. */
  resolveWorkflowRequesterFolder?: (context: ActionExecutorContext,
    ...input: Parameters<import('@/daemon/workflows/resolveWorkflowWorkspace').ResolveWorkflowRequesterFolder>) => Promise<string | undefined>;
  workflowAcceptedAuthorizationCurrentness?: (input: Readonly<{
    authorization: import('@happier-dev/protocol').WorkflowAcceptedAuthorizationV1;
    reservation?: import('@/daemon/workflows/recovery').WorkflowDiscussionModelReservationReplay;
    signal?: AbortSignal;
  }>) => boolean | Promise<boolean>;
}> & SessionMetadataCryptoContext & ExternalActionHomeBinding & CliActionExactHomeTarget;


export type ExecutionRunActionTransportOptions = NonNullable<
  Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2]
> & Readonly<{ runtimeAccountContext?: RpcActionExecutorContext }>;

export type ResolvedSessionTransport = Extract<
    Awaited<ReturnType<typeof resolveSessionTransportContext>>,
    Readonly<{ ok: true }>
  > & Readonly<{
    homeServerIdentityId?: string | null;
    heldSessionOwnerMetadata?: Record<string, unknown> | null;
    heldSessionPersonStoppedAt?: number;
    heldSessionKeptForReopen?: true;
  }>;
