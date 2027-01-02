import { exchangeAfterHomeReconnect, isHomeReconnectInterruption } from '@/api/client/retryHomeOperation';
import { randomUUID } from 'node:crypto';
import { createActionExecuteFailureError, readActionFailureCauseV1, createActionRefusalDetailsV1, isActionExecuteFailure, projectActionFailureCauseV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import type { CliActionDepsParams, ResolvedSessionTransport } from './cliActionDeps/types';
import { actionStartTargetUnavailableV1, measureActionStartPhaseV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import type { logger } from '@/ui/logger';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, readScopedRunSignIns } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readRequesterAccountEncryptionMaterialSnapshot, readSignedRequesterContentRefusal, requireSignedRequesterAccountContentCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { ACTION_INVOKE_ACTION_ID_V1, WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation, resolveHostStampedAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { bindPressedRestrictedStartToCredentials, readPressedWorkflowMaterial } from '@/daemon/workflows/restrictedWorkflowRunClaimPlaintext';
import { WorkflowRepositoryDefinitionGetResultV1Schema, WorkflowRunStartRequestV1Schema, workflowActionAddressesRepositoryV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { projectWorkspaceRefV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { PROJECT_WORKFLOW_TRUST_PURPOSE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { getPathRemainderWithinBase } from '@/session/handoff/paths/sessionHandoffPathNormalization';
import { ACTION_OPERATION_RPC_METHODS_V2 } from '@happier-dev/protocol/actions/operations/v1';
import type { ResolvedSessionPullRequestBindingInputV1 } from './createCliActionDeps';
import type { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import { DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { admitHeldWorkflowRunEncryptionV1, resolveWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { projectWorkflowRepositoryDefinitionV1, resolveWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionResolverV1';
import { formatWorkflowDefinitionRefV1, parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { projectWorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { ActionExecutorDeps, ActionExecutorContext, WorkflowActionExecuteArgs, PersistedBackendTargetRefV2 } from '@happier-dev/protocol';
import { readReviewDocumentEditionV1 } from '@happier-dev/protocol/actions/executor/review/rounds';
import { writePersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { WorkflowStepExecutionSelectionSchema, WorkflowIngressContextV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { resolveExplicitSessionSpawnMachineTarget } from '@happier-dev/protocol/actions/sessionSpawnMachineTarget';
import { ExecutionRunGetResponseAnswerSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { projectWorkflowHomeDisabledActionFailureV1, WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { createWorkflowHostActionContractReader, type ReadLocalWorkflowActionSpec } from './workflowHostActionContract';
import type { requestDaemonSignedRootActionExecution } from '@/daemon/controlClient';
import type { doesWorkflowImmediateEligibleStepTargetSession } from '@/daemon/workflows/coordinator';
import { configuration } from '@/configuration';
import { resolveCliFeatureDecisionEnvironment } from '@/features/featureDecisionInputs';
import type { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { projectApprovalRequestForPublicRead } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import type { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createWorkflowDefinitionActions } from './workflowDefinitions';
import { createCliWorkflowTriggerActions } from './workflowTriggers';
import type { RoleSourceReader } from '@/session/roles/roleSources';
import { watchAcceptedRunContext } from './tokenStartContext';
import { decodeJwtPayload, readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAuthTokenProvenance } from '@happier-dev/protocol/auth/authToken';
import { SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import { projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { createSessionRunReportPolicyReader } from '@/api/sessionFollowCreationPreferences';
import type { createWorkflowActionExecutor, normalizeWorkflowActionThrownError } from './workflowActionExecutor';
import type { createWorkflowRunActionOwner } from './workflowRunActions';
import type { ReadCombinedRunHostV1, WorkflowAccountRunActionDeps, WorkflowCombinedRunStartV1 } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { readCurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';
import type { CombinedMachineSetupInvocationRead } from '@/machines/setup/composeMachineSetup';
import { createWorkflowActorConsentPortV1, readWorkflowTriggerSessionCapabilities } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import type { WorkflowActionAutomationChecksV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import type { createCommittedInputTypeDeps } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCredentialedWorkflowMaterializationHostV1, createRestrictedWorkflowMaterializationHostV1, projectWorkflowConversationRoleSelection, projectWorkflowOriginRoleSelection } from './workflowMaterializationHost';
import { keepRunFollowUpContent } from '@/daemon/workflows/runFollowUpContent';
import type { createWorkflowApprovedOperationReader } from '@/daemon/workflows/workflowApprovedOperation';
import { createCredentialedWorkflowRunEncryptionResolver, createWorkflowActionAdmissionReader } from '@/daemon/workflows/workflowActionAdmission';
import { createWorkflowActionContextResolver, createWorkflowActionReplayPolicyReader, createWorkflowActionReplayStartContextReader } from '@/daemon/workflows/workflowActionContext';
import type { createWorkflowInvocationRecoveryObserver, observeWorkflowInvocationRecoveryEvidence, resolveWorkflowSessionConversation } from '@/daemon/workflows/invocationRecoveryObserver';
import type { createWorkflowInvocationRecoveryFactWriter } from '@/daemon/workflows/recovery';
import type { createWorkflowRunPushNotificationClient } from '@/daemon/workflows/production';
import type { createWorkflowRunReviewEntryNotificationHandler } from '@/notifications/activity/dispatchWorkflowRunUpdateNotification';
import type { getWorkflowRuntimeFeatureDecision } from '@/daemon/automation/workflowFeatureGate';
import type { listCurrentAccountMachines } from '@/api/machine/resolveCurrentAccountMachineTarget';
import type { admitWorkflowProjectWorkspace, restoreRecordedWorkflowWorkspace } from '@/daemon/workflows/resolveWorkflowWorkspace';
import type { ProjectAccountRowsSelection } from '@/workspaces/projectAccountRows';
import { createAutomationAccountEncryptionMaterialSnapshotV1, resolveValidatedAutomationAccountEncryptionV1 } from '@/plugins/runtime/automations/automationAccountCurrentness';
import { isAvailableE2eeAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import type { fetchChangesAccountId } from '@/api/changes';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import type { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { createDiscussionActionDeps } from '@/discussions/discussionActionDeps';
import type { resolveWorkflowDiscussionOrigin } from '@/daemon/workflows/workflowDiscussion';
import { type createCliBoundSessionMetadataReader, type resolveCliActionCallerSession, projectCliSessionWorkflowTarget, resolveCliActionCallerWorkflowTarget } from './resolveCliActionCallerSession';
import type { getExecutionRun } from '@/session/services/executionRuns';
import type { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import type { resolveWorkspaceRefById } from '@/workspaces/workspaceRefsV1';
import type { isServerFeaturesProbeRetryable, CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { ExecutionRunActionTransportOptions } from './cliActionDeps/types';
import type { CliMachineActionCall } from './cliActionDeps/machineTransport';
import { readAcceptedLimitedTokenReviewWorkflow } from '@/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import type { CliWorkflowRunStorage } from './workflowRunStorage';
import type { SessionPullRequestBindingResultV1 } from '@happier-dev/channels-protocol/v1';
import type { WorkflowIngressContextV1 } from '@happier-dev/protocol';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { readSessionLegacyMetadata } from './cliActionDeps/sessionStateReaders';
import { isRestrictedWorkflowStartBindingV1, readAdmittedRequesterAccessClassV1, readsOnlyNamedContentV1, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { readSessionWorkCapacityV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';


/** Signs the exact Home reads that open an origin Session with the API-token root's own projection. */
async function signTokenOriginSessionReads(
  http: NonNullable<ExternalActionExecutionAuthorizationV1['requesterHttpProjection']>,
  effectActionId: string, sessionId: string, signal?: AbortSignal,
): Promise<ReadonlyMap<string, Readonly<Record<string, string>>> | undefined> {
  const { sessionDetailRequestPath } = await import('@/session/transport/http/sessionsHttp');
  // The plugin Start's origin read asks for the plain and the access-projected Session detail.
  const paths = [ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    ...([undefined, 1] as const).map(version => sessionDetailRequestPath(sessionId, version))];
  const signed = await Promise.all(paths.map(path => http.createRequestHeaders({ method: 'GET', path, effectActionId,
    ...(signal ? { signal } : {}) })));
  const headers = new Map<string, Readonly<Record<string, string>>>();
  for (const [index, path] of paths.entries()) {
    const signedHeaders = signed[index];
    if (!signedHeaders) return undefined;
    headers.set(path, { ...signedHeaders });
  }
  return headers;
}

export type CliWorkflowFamilyHost = Readonly<{
  readLocalActionSpec: ReadLocalWorkflowActionSpec;
  listContributedActionDefinitions?: Parameters<typeof createCliWorkflowTriggerActions>[0]['listContributedActionDefinitions'];
  nativeAccount?: Parameters<typeof createCliWorkflowTriggerActions>[0]['nativeAccount'];
  deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']>;
  executeFilesystem: NonNullable<ActionExecutorDeps['filesystemActionExecute']>;
  roleArtifactStore: ReturnType<typeof createCredentialedAccountArtifactStore> | undefined;
  /** Absent: the materializer reads Roles with the family's own sign-in. */
  readRoleSources?: RoleSourceReader;
  /** The family runs a proven limited token's start with this computer's own sign-in, so that sign-in seals the Run. */
  sealsWithOwnSignIn?: true;
  projectHomeId: string;
  actionHomeId: string;
  callMachineAction: CliMachineActionCall;
  sessionList: ActionExecutorDeps['sessionList'];
  sessionRead?: ActionExecutorDeps['sessionRead'];
  approvalsStore: ReturnType<typeof createCliApprovalsArtifactStore> | null;
  readCurrentSessionMetadata: ReturnType<typeof createCliBoundSessionMetadataReader>;
  resolveAgentStartContext: NonNullable<ActionExecutorDeps['resolveAgentStartContext']>;
  isSameActionHomeId: (serverId: string) => boolean;
  resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
  resolveCurrentSessionValue: (key: 'path' | 'host' | 'machineId', signal?: AbortSignal) => Promise<string | null>;
  resolveProjectHomeIdentity: () => Promise<string>;
  readServerFeaturesSnapshot: () => Promise<CliServerFeaturesSnapshot | undefined>;
  resolveActionCallerSession: (context: ActionExecutorContext) => ReturnType<typeof resolveCliActionCallerSession>;
  resolveSessionAgentIdentity: (metadata: Record<string, unknown> | null | undefined, backendTarget?: PersistedBackendTargetRefV2 | null) => Promise<Extract<NonNullable<WorkflowIngressContextV1['agentTarget']>, { kind: 'agent' }>['identity'] | undefined>;
  invokeSessionPullRequestBinding: (input: ResolvedSessionPullRequestBindingInputV1, caller?: ActionExecutorContext) => Promise<SessionPullRequestBindingResultV1>;
  resolveTransportForSession: (idOrPrefix: string, signal?: AbortSignal, caller?: Readonly<{ context: ActionExecutorContext; actionId: ActionId }>, expectedSessionAddress?: ActionExecutorContext['expectedSessionAddress']) => Promise<ResolvedSessionTransport | Readonly<{
    ok: false;
    code: string;
    candidates?: string[];
  }>>;
  readTransportSessionOwnerMetadata: (transport: ResolvedSessionTransport) => ReturnType<typeof tryDecryptSessionOwnerMetadataView>;
  callSessionRpcForTransport: (transport: ResolvedSessionTransport, methodSuffix: string, request: unknown, signal?: AbortSignal, timeoutMs?: number | null) => Promise<unknown>;
  callDetachedExecutionRunRpc: (sessionId: string | null, method: string, request: unknown, opts?: ExecutionRunActionTransportOptions) => Promise<unknown>;
  accountCallerContext: (context: ActionExecutorContext) => ActionExecutorContext;
  callerSessionResolution: (context: ActionExecutorContext) => Parameters<typeof resolveCliActionCallerSession>[0];
  normalizeStringValue: (value: unknown) => string | null;
  readExecutionRunTransportMachineId: (transport: ResolvedSessionTransport) => string | null;
}>;
type PrepareInitialTriggers = NonNullable<ReturnType<typeof createCliWorkflowTriggerActions>['prepareSessionInitialTriggers']>;
export type PrepareSessionInitialAutomations = (input: Parameters<PrepareInitialTriggers>[0]) => Promise<Readonly<{
  initialTriggers: Awaited<ReturnType<PrepareInitialTriggers>>;
  releaseUnusedCustody?: () => Promise<void>;
}>>;

export type CliWorkflowFamily = Readonly<{
  prepareSessionInitialAutomations: PrepareSessionInitialAutomations;
  actionAutomationChecks: WorkflowActionAutomationChecksV1 | null;
  workflowTriggers: ReturnType<typeof createCliWorkflowTriggerActions> | null;
  prepareNativeGoalOwner: (signal?: AbortSignal) => Promise<void>;
  resolveWorkflowMaterializer: ReturnType<typeof createCredentialedWorkflowMaterializationHostV1> | null;
  readWorkflowApprovedOperation: ReturnType<typeof createWorkflowApprovedOperationReader> | undefined;
  readWorkflowActionReplayPolicy: ReturnType<typeof createWorkflowActionReplayPolicyReader>;
  readWorkflowActionStartContext: NonNullable<ActionExecutorDeps['resolveAgentStartContext']>;
  workflowAction: ActionExecutorDeps['workflowAction'] | null;
  workflowActionPort: NonNullable<ActionExecutorDeps['workflowAction']>;
  prepareWorkflowRunStartApproval: (request: Parameters<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>>[0],
    presentationDeps: Pick<ActionExecutorDeps, 'homeDomainAction'>) => ReturnType<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>>;
  startCombinedWorkflow: (request: WorkflowCombinedRunStartV1) => Promise<unknown>;
  waitForCombinedWorkflow: (request: WorkflowCombinedRunStartV1, runId: string) => Promise<unknown>;
  readCombinedWorkflowInvocations: (request: WorkflowCombinedRunStartV1, read: CombinedMachineSetupInvocationRead) => Promise<unknown>;
}>;
export type CliWorkflowTriggerList = NonNullable<CliWorkflowFamily['workflowTriggers']>['list'];
type ApprovalRunCredentials = ReturnType<NonNullable<CliActionDepsParams['readWorkflowApprovalRunCredentials']>>;

type WorkflowActionArgs = Parameters<NonNullable<ActionExecutorDeps['workflowAction']>>[0] & Readonly<{
  pluginOrigin?: Readonly<{
    conversation: NonNullable<Awaited<ReturnType<typeof resolveWorkflowSessionConversation>>>;
    authorized: import('@/daemon/workflows/authorizedSession').WorkflowAuthorizedSession;
  }>;
}>;

export function createCliWorkflowFamily(
  params: CliActionDepsParams,
  host: CliWorkflowFamilyHost,
  runStorage: CliWorkflowRunStorage,
): CliWorkflowFamily {
  const { roleArtifactStore, readRoleSources, projectHomeId, actionHomeId, callMachineAction, sessionList, sessionRead, approvalsStore, readCurrentSessionMetadata, resolveAgentStartContext, isSameActionHomeId, resolveServerRequestHeaders, resolveCurrentSessionValue, resolveProjectHomeIdentity, readServerFeaturesSnapshot, resolveActionCallerSession, resolveSessionAgentIdentity, invokeSessionPullRequestBinding, resolveTransportForSession, readTransportSessionOwnerMetadata, callSessionRpcForTransport, callDetachedExecutionRunRpc, accountCallerContext, callerSessionResolution, normalizeStringValue, readExecutionRunTransportMachineId } = host;

  /** The stored approval carries private origin fields that the settlement's strict public read refuses. */
  const detachedRunObservationOptions = (machineId: string, context?: ActionExecutorContext,
    signal = context?.signal): ExecutionRunActionTransportOptions => ({
    exactMachineId: machineId,
    targetMachineId: machineId,
    ...(context ? { actionCaller: context.actionCaller, authority: context.authority,
      workflowRunId: context.executionRunWorkflowRunId,
      externalActionExecutionAuthorization: context.externalActionExecutionAuthorization,
      runtimeAccountContext: { ...context, actionRequestId: randomUUID() } } : {}),
    ...(signal ? { signal } : {}),
  });

  const readApprovalForObservation = async (artifactId: string): Promise<unknown> => {
    const stored = await approvalsStore?.approvalsGet({ artifactId, serverId: null });
    return stored ? projectApprovalRequestForPublicRead(stored) : null;
  };
  const { workflowRunServerHttpBaseUrl, createWorkflowRunStorage, workflowRunStorage } = runStorage;

  const resolveWorkflowSessionAgentTarget = async (
    metadata: Record<string, unknown> | null | undefined,
    backendTarget: PersistedBackendTargetRefV2 | null | undefined,
  ): Promise<WorkflowIngressContextV1['agentTarget']> => {
    const target = backendTarget?.kind === 'backend' && backendTarget.sourceKind === 'configured'
      ? writePersistedBackendTargetRefV2(backendTarget) : backendTarget;
    if (target?.kind === 'agent') return target;
    const identity = await resolveSessionAgentIdentity(metadata, target);
    return identity ? { kind: 'agent', identity } : undefined;
  };

  const resolveTriggerSession: NonNullable<Parameters<typeof createCliWorkflowTriggerActions>[0]['resolveSession']> = async (sessionId, caller, options) => {
    const transport = await resolveTransportForSession(sessionId, caller?.signal);
    if (!transport.ok) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
    const metadata = readTransportSessionOwnerMetadata(transport);
    const machineId = normalizeStringValue(transport.rawSession.machineId) ?? normalizeStringValue(metadata?.machineId);
    const candidatePath = normalizeStringValue(metadata?.path) ?? normalizeStringValue(transport.rawSession.path) ?? '';
    const directory = machineId ? resolveSessionWorkspaceRootForMachine({ metadata, machineId, candidatePath }).machinePath : null;
    if (!machineId || !directory) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
    const active = transport.rawSession.active === true;
    const capabilities = active && options?.checkNativeGoalOwner === true
      ? await readWorkflowTriggerSessionCapabilities(payload => callSessionRpcForTransport(
        transport, SESSION_RPC_METHODS.SESSION_GOAL_GET, payload, caller?.signal, null), options.rolePolicy)
      : { nativeGoalOwner: active ? null : false };
    const { resolveBackendTargetFromSessionMetadata } = await import("@/session/backendTargets/resolveBackendTargetFromSessionMetadata");
    const agentTarget = await resolveWorkflowSessionAgentTarget(metadata, resolveBackendTargetFromSessionMetadata(metadata));
    const selection = agentTarget ? WorkflowStepExecutionSelectionSchema.safeParse({
      agentTarget, ...(metadata?.permissionMode ? { permissionMode: metadata.permissionMode } : {}),
    }) : null;
    return { project: { machineId, directory }, ...capabilities,
      ...(selection?.success ? { executionSelection: selection.data } : {}) };
  };

  const actorAccountId = params.credentials ? readAccountIdFromToken(params.credentials.token) : null;
  const createDefinitions = (pressedAuthorization?: NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']>) => params.credentials
    ? createWorkflowDefinitionActions({ referenceServerId: params.serverId ?? projectHomeId,
      allocateDefinitionId: async (owner, signal) => owner?.kind === 'team' ? randomUUID()
        : roleArtifactStore!.allocateLibraryArtifactId(undefined, { signal }),
      artifactStore: {
      ...roleArtifactStore!,
      read: async (artifactId, options) => {
        // An encrypted guest's sign-in can't open its saved Workflows here; its own device sent the ones this start uses.
        const sources = pressedAuthorization ? readPressedWorkflowMaterial(pressedAuthorization)?.sources : params.credentials?.heldWorkflowRun?.savedSources;
        const held = sources?.find(source => source.artifactId === artifactId);
        // That device checked who wrote them before it sealed them, and left out a name it couldn't vouch for.
        if (held) return { ...held, authoredBy: 'account', ...(held.provenance?.savedBy ? { bodyWrittenBy: held.provenance.savedBy.accountId } : {}) };
        if (pressedAuthorization) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        return await roleArtifactStore!.read(artifactId, {
          ...(options?.signal ? { signal: options.signal } : {}),
          prepareRecipients: false,
          includeSharedAudience: false,
          ...(options?.requireAccountAuthorship ? { ownerAuthorshipRecovery: 'workflow' as const } : {}),
        });
      },
      readPublicLinkResource: (id, signal) => roleArtifactStore!.readKeyholdingContent(id, { signal }),
      readListScope: () => actorAccountId ? { accountId: actorAccountId, homeId: actionHomeId } : null,
    },
      readReadingActionDefinition: async (id, _context, caller) =>
        (await host.listContributedActionDefinitions?.({ id }, caller))?.find(definition => definition.id === id),
      readWorkflowTriggerEvents: (input) => {
        if (!workflowTriggers) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        return workflowTriggers.readWorkflowTriggerEvents(input);
      },
      readWorkflowTriggerSummaries: (definitionIds) => {
        if (!workflowTriggers) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        return workflowTriggers.readWorkflowSummaries(definitionIds);
      },
      resolveMaterializer: (target) => {
        if (!resolveWorkflowMaterializer) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        return resolveWorkflowMaterializer(target);
      },
      saveWorkflowSchedule: (input, caller) => {
        if (!workflowTriggers) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        return workflowTriggers.saveWorkflowSchedule(input, caller);
      },
      removeWorkflowTriggers: async (definitionId, caller) => {
        if (!workflowTriggers) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
        return workflowTriggers.removeForWorkflow(definitionId, caller);
      } })
    : null;

  const workflowDefinitions = createDefinitions();
  const resolveWorkflowMaterializer: ReturnType<typeof createCredentialedWorkflowMaterializationHostV1> | null = params.credentials && workflowDefinitions
    ? createCredentialedWorkflowMaterializationHostV1({
      credentials: params.credentials, ...(readRoleSources ? { readRoleSources } : {}),
      serverId: projectHomeId, serverIdentityId: params.serverIdentityId,
      externalActionMachineInstallationId: params.externalActionMachineInstallationId,
      externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey,
      savedSecretOperationContext: params.savedSecretOperationContext,
      ...(params.serverHttpBaseUrl ? { serverHttpBaseUrl: params.serverHttpBaseUrl } : {}),
      callMachineAction,
      ...(params.machineActionDirectTargetTransport ? { heldRunMachineTransport: params.machineActionDirectTargetTransport } : {}),
      readHostActionContract: createWorkflowHostActionContractReader({ ...params, credentials: params.credentials }, host.readLocalActionSpec),
      readWorkflowDefinition: (ref, signal, requireAccountAuthorship) => resolveWorkflowDefinitionRefV1(formatWorkflowDefinitionRefV1(ref), {
        readPluginWorkflows: workflowDefinitions.readPluginWorkflows,
        readArtifact: (definitionId, readSignal) => workflowDefinitions.read({ definitionId, signal: readSignal, requireAccountAuthorship }),
        ...(signal ? { signal } : {}),
      }),
    }) : null;
  const workflowTriggers: ReturnType<typeof createCliWorkflowTriggerActions> | null = params.credentials && workflowDefinitions
    ? createCliWorkflowTriggerActions({ credentials: params.credentials,
      ...(host.listContributedActionDefinitions ? { listContributedActionDefinitions: host.listContributedActionDefinitions } : {}),
      ...(params.workflowRequesterCustody ? { workflowRequesterCustody: params.workflowRequesterCustody } : {}),
      ...(params.automaticTriggerRenewal ? { automaticRenewal: params.automaticTriggerRenewal } : {}),
      requesterCustody: { serverId: params.serverId ?? projectHomeId, serverIdentityId: params.serverIdentityId,
        isCredentialCurrent: params.isCredentialCurrent,
        readRunKeyCensus: signal => workflowRunStorage.execute({ operation: 'run-key.census', runId: randomUUID(), sourceArtifactId: null,
          visibleTeamId: null }, signal ? { signal } : {}) },
      ...(host.nativeAccount ? { nativeAccount: host.nativeAccount } : {}),
      deploymentAction: host.deploymentAction,
      sessionList,
      sessionRead,
      resolveAgentStartContext,
      pullRequests: {
        listLinks: async (sessionId, caller) => {
          const result = await invokeSessionPullRequestBinding({ kind: 'list', sessionId }, caller);
          if (result.kind !== 'links') throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details: createActionRefusalDetailsV1('target_unavailable', 'channels_operation_mismatch') });
          return [...result.pullRequestLinks];
        },
        attach: async ({ sessionId, pullRequest, ...target }, caller) => {
          try {
            const result = await invokeSessionPullRequestBinding({ kind: 'attach', sessionId, pullRequest,
              target: { ...target, origin: 'automatic' } }, caller);
            if (result.kind !== 'attached') throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details: createActionRefusalDetailsV1('target_unavailable', 'channels_operation_mismatch') });
          } catch (error) {
            try {
              if (error instanceof Error && !caller?.signal?.aborted && !readActionErrorCodeV1(error)) {
                const { logger } = await import('@/ui/logger');
                const topFrame = error.stack?.split('\n').find(line => /^\s+at /u.test(line))?.trim();
                logger.warnLocalFile('Workflow PR binding attachment exception', {
                  requestId: caller?.actionRequestId,
                  message: redactBugReportSensitiveText(error.message),
                  ...(topFrame ? { topFrame: redactBugReportSensitiveText(topFrame) } : {}),
                });
              }
            } catch { /* Diagnostics cannot replace the committed write's follow-up result. */ }
            throw error;
          }
        },
        removeTrigger: async (input, caller) => {
          const result = await invokeSessionPullRequestBinding({ kind: 'removeTrigger', ...input }, caller);
          if (result.kind !== 'removed') throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', details: createActionRefusalDetailsV1('target_unavailable', 'channels_operation_mismatch') });
        },
      },
      ...(params.serverHttpBaseUrl ? { serverHttpBaseUrl: params.serverHttpBaseUrl } : {}),
      resolveWorkflow: async (ref, selection) => {
        const machineId = selection?.project?.machineId;
        const caller = selection?.caller;
        const resolved = await resolveWorkflowDefinitionRefV1(ref, {
          signal: caller?.signal,
          readRepository: async workflow => {
            const project = selection?.project;
            if (!project || !ownedWorkflowAction) return null;
            const result = await ownedWorkflowAction({
              actionId: WORKFLOW_DEFINITION_GET_ACTION_ID_V1, input: { workflow },
              context: { ...accountCallerContext(caller ?? { surface: 'cli' }),
                externalActionTarget: { kind: 'machine', machineId: project.machineId, project } },
            });
            if (isActionExecuteFailure(result)) throw createActionExecuteFailureError(result);
            return projectWorkflowRepositoryDefinitionV1(WorkflowRepositoryDefinitionGetResultV1Schema.parse(result));
          },
          readPluginWorkflows: machineId && params.machineActionDirectTargetTransport?.machineId !== machineId
            ? async (workflow, signal) => {
              const source = workflow ? parseWorkflowDefinitionRefV1(workflow) : null;
              if (source?.kind !== 'plugin') return [];
              const raw = await callMachineAction({
                machineId, serverId: params.serverId ?? configuration.activeServerId,
                method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                request: { machineId, selection: 'workflowSource', workflowSource: source.contribution },
                exactMachine: true, requireCurrentMachine: true, context: caller, authority: caller?.authority, signal,
              });
              const result = DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(raw);
              if (!result.success) return [];
              const entry = result.data.projection.familiesById.workflows?.entriesById[buildQualifiedPluginContributionKey(source.contribution)];
              return entry?.pluginId ? [projectWorkflowPluginSourceV1({
                pluginId: entry.pluginId, pluginVersion: entry.pluginVersion, definition: entry.definition,
              })] : [];
            }
            : workflowDefinitions.readPluginWorkflows,
          readArtifact: (definitionId, signal) => workflowDefinitions.read({ definitionId, ...(signal ? { signal } : {}) }),
        });
        if (!resolved) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        return resolved;
      },
      resolveSession: resolveTriggerSession,
      resolveMaterializer: async (target, caller) => {
        if (!resolveWorkflowMaterializer) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        return resolveWorkflowMaterializer({ ...target, signal: caller.signal, caller });
      },
      resolveRunTrigger: async (runId) => {
        const raw = await workflowRunStorage.execute({ operation: 'get', runId });
        const run = raw !== null && typeof raw === 'object' && 'run' in raw ? WorkflowRunSummaryV1Schema.safeParse(raw.run) : null;
        if (!run?.success || run.data.id !== runId || run.data.origin.kind !== 'automation') return null;
        const origin = run.data.origin;
        return run.data.automationScopeSessionId && origin.cause && 'triggerId' in origin.cause && origin.cause.triggerId
          ? { sessionId: run.data.automationScopeSessionId, triggerId: origin.cause.triggerId, automationId: origin.automationId } : null;
      },
      resolveRunSource: async (source, caller) => {
        if (source.kind === 'workflow_run') {
          const raw = await workflowRunStorage.execute({ operation: 'get', runId: source.runId },
            caller?.signal ? { signal: caller.signal } : undefined);
          const run = raw !== null && typeof raw === 'object' && 'run' in raw ? WorkflowRunSummaryV1Schema.safeParse(raw.run) : null;
          if (!run?.success || run.data.id !== source.runId) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
          return { terminal: isTerminalAutomationRunStateV3(run.data.state) };
        }
        let raw: unknown;
        if (source.sessionId) {
          const transport = await resolveTransportForSession(source.sessionId, caller?.signal);
          if (!transport.ok || readExecutionRunTransportMachineId(transport) !== source.machineId) {
            throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
          }
          const { getExecutionRun } = await import("@/session/services/executionRuns");
          const observed = await getExecutionRun({ ...transport, token: params.token, sessionId: transport.sessionId,
            request: { runId: source.runId }, ...(caller?.signal ? { signal: caller.signal } : {}) });
          if (!observed.ok) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
          raw = observed.data;
        } else {
          raw = await callDetachedExecutionRunRpc(null, SESSION_RPC_METHODS.EXECUTION_RUN_GET,
            { runId: source.runId }, detachedRunObservationOptions(source.machineId, caller));
        }
        const result = ExecutionRunGetResponseAnswerSchema.safeParse(raw);
        if (!result.success || result.data.run.runId !== source.runId) {
          throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        }
        return { terminal: isExecutionRunTerminalStatus(result.data.run.status) };
      },
    })
    : null;

  const prepareSessionInitialAutomations: PrepareSessionInitialAutomations = async input => {
    if (!workflowTriggers) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
    const initialTriggers = await workflowTriggers.prepareSessionInitialTriggers(input);
    const custody = params.sessionSpawnBirthContext?.workflowRequesterCustody ?? params.workflowRequesterCustody;
    const retained = await custody?.retainInitialTriggers?.(initialTriggers);
    return { initialTriggers, ...(retained ? { releaseUnusedCustody: async () => {
      try {
        await retained.cleanupOnFailure();
      } catch (error) {
        const { logger } = await import('@/ui/logger');
        logger.warnLocalFile('[Session creation] Initial-trigger custody cleanup failed',
          projectActionFailureCauseV1(error, 'session.initial_trigger_custody_cleanup'));
      }
    } } : {}) };
  };

  const resolveWorkflowIngressContext = async (
    context: ActionExecutorContext,
  ): Promise<ReturnType<typeof WorkflowIngressContextV1Schema.parse> | undefined> => {
    const session = await resolveActionCallerSession(context);
    if (!session) return undefined;

    // The live Session client is the canonical current Agent authority for the
    // hosting Session. The synced Session record is a fallback for a field the
    // live context does not supply, never an unconditional prerequisite.
    const agentTarget = await resolveWorkflowSessionAgentTarget(session.metadata, session.backendTarget);
    const { machineId, directory } = session;
    return WorkflowIngressContextV1Schema.parse({
      ...(agentTarget ? { agentTarget } : {}),
      ...(machineId ? { machineId } : {}),
      ...(directory ? { directory } : {}),
    });
  };
  const resolveWorkflowEncryption = async (context: ActionExecutorContext, signal?: AbortSignal, actionId?: string, approvalRunCredentials?: ApprovalRunCredentials) => {
    const authorization = context.externalActionExecutionAuthorization;
    const requester = readRequesterAccountActionContext(authorization);
    const requesterHttp = requester ? undefined : authorization?.requesterHttpProjection;
    const pressed = authorization && isRestrictedWorkflowStartBindingV1(authorization.binding);
    const birth = readPressedWorkflowMaterial(authorization)?.birth;
    const credentials = pressed && authorization && params.credentials
      ? bindPressedRestrictedStartToCredentials(params.credentials, authorization.binding.workflowRequesterConfirmation!.runId,
          authorization.binding.accountId, birth ?? null)
      : approvalRunCredentials ?? (host.sealsWithOwnSignIn ? params.credentials : requester?.credentials ?? params.credentials);
    if (pressed && authorization?.binding.accountEncryptionMode === 'e2ee' && !birth) {
      throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
    }
    // A signed root for another Account that carries neither custody nor an
    // admitted projection never borrows this executor's Account material.
    if (!credentials || authorization && !requester && !requesterHttp
      && authorization.binding.accountId !== readAccountIdFromToken(credentials.token)) {
      throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
    }
    const currentnessHome = requesterHttp?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl;
    const home = currentnessHome === workflowRunServerHttpBaseUrl ? params.workflowHomeReadConnection : undefined;
    return admitHeldWorkflowRunEncryptionV1(await resolveValidatedAutomationAccountEncryptionV1({
      signal: signal ?? context.signal ?? new AbortController().signal,
      resolveAccountEncryptionCurrentness: currentnessSignal => exchangeAfterHomeReconnect(home, currentnessSignal, () => {
        if (requester) return Promise.resolve(requester.accountEncryptionCurrentness);
        // Session birth keeps its existing signed requester transport. It has
        // no finite Account context and cannot borrow Machine custody instead.
        if (authorization && actionId) {
          const authorizationHeaders = resolveServerRequestHeaders(context, actionId, {
            method: 'GET', path: '/v1/account/encryption/currentness',
          });
          if (!authorizationHeaders) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
          // The signed proof selects authority; only its admitted requester
          // projection may supply content material, never the receiver Account.
          return fetchAccountEncryptionCurrentness({ token: requesterHttp ? authorization.token : credentials.token,
            ...(requesterHttp ? {} : { credentials }),
            serverBaseUrl: currentnessHome, authorizationHeaders, signal: currentnessSignal });
        }
        const scope = { token: credentials.token, serverBaseUrl: workflowRunServerHttpBaseUrl,
          ...(currentnessSignal ? { signal: currentnessSignal } : {}) };
        return readAccountEncryptionCurrentnessForRead({ ...scope, credentials });
      }),
      resolveAccountEncryptionMaterial: async () => pressed ? null : requesterHttp && !host.sealsWithOwnSignIn
        ? readRequesterAccountEncryptionMaterialSnapshot(authorization)
        : createAutomationAccountEncryptionMaterialSnapshotV1(credentials),
    }), credentials.heldWorkflowRun);
  };
  const workflowCredentials = params.credentials;
  let workflowApprovedOperationReader: CliWorkflowFamily['readWorkflowApprovedOperation'];
  const readWorkflowApprovedOperation: CliWorkflowFamily['readWorkflowApprovedOperation'] = workflowCredentials
    ? async request => {
      if (!workflowApprovedOperationReader) {
        const { createWorkflowApprovedOperationReader } = await import('@/daemon/workflows/workflowApprovedOperation');
        workflowApprovedOperationReader ??= createWorkflowApprovedOperationReader({
          nativeAccountId: readAccountIdFromToken(workflowCredentials.token) ?? undefined,
          storage: workflowRunStorage,
          resolveEncryption: createCredentialedWorkflowRunEncryptionResolver({ credentials: workflowCredentials,
            serverHttpBaseUrl: workflowRunServerHttpBaseUrl, homeReadConnection: params.workflowHomeReadConnection }),
        });
      }
      return workflowApprovedOperationReader(request);
    }
    : undefined;
  const readWorkflowActionAdmission = params.credentials ? createWorkflowActionAdmissionReader({
    nativeAccountId: readAccountIdFromToken(params.credentials.token) ?? undefined,
    storage: workflowRunStorage,
    resolveEncryption: createCredentialedWorkflowRunEncryptionResolver({ credentials: params.credentials,
      serverHttpBaseUrl: workflowRunServerHttpBaseUrl, homeReadConnection: params.workflowHomeReadConnection }),
  }) : null;
  const resolveWorkflowActionContext = resolveWorkflowMaterializer
    ? createWorkflowActionContextResolver(resolveWorkflowMaterializer) : null;
  const readWorkflowActionReplayPolicy = createWorkflowActionReplayPolicyReader(
    readWorkflowActionAdmission, resolveWorkflowActionContext,
  );
  const readWorkflowActionStartContext = createWorkflowActionReplayStartContextReader(
    readWorkflowActionAdmission, resolveWorkflowActionContext,
  );
  const resolveWorkflowRunEncryption = async (
    caller: Readonly<{ actionId: string; context: ActionExecutorContext }>,
    signal?: AbortSignal,
    approvalRunCredentials?: ApprovalRunCredentials,
  ) => {
    const resolved = await resolveWorkflowEncryption(caller.context, signal, caller.actionId, approvalRunCredentials);
    if (resolved.kind === 'unavailable' && 'cause' in resolved) {
      const { classifyServerEndpointError } = await import('@/api/client/classifyServerEndpointError');
      if (isHomeReconnectInterruption(resolved.cause) || classifyServerEndpointError(resolved.cause).retryable) throw resolved.cause;
    }
    if (resolved.kind !== 'available') {
      // The mode owner returns no cause when this read was cancelled or Home's
      // currentness reading is unusable (for example E2EE without a content key).
      const ownerCode = resolved.kind === 'retry' ? 'encryption_material_unavailable'
        : 'cause' in resolved && resolved.cause !== undefined ? null
        : (signal ?? caller.context.signal)?.aborted ? 'cancelled' : 'account_encryption_currentness_invalid';
      throw Object.assign(new Error('content_unavailable'), {
        code: 'content_unavailable', failureCause: ownerCode === null
          ? projectActionFailureCauseV1(resolved.kind === 'unavailable' ? resolved.cause : undefined, 'workflow.run.encryption')
          : readActionFailureCauseV1({ phase: 'workflow.run.encryption', errorClass: 'UnknownThrownValue', errorCode: ownerCode, httpStatus: null }),
      });
    }
    if ('heldRun' in resolved || !isAvailableE2eeAutomationAccountEncryptionV1(resolved)) return resolved;
    const authorization = caller.context.externalActionExecutionAuthorization;
    const requester = authorization && authorization.binding.accountId === authorization.binding.custodianAccountId
      ? readRequesterAccountActionContext(authorization) : null;
    const credentials = approvalRunCredentials ?? (authorization && !host.sealsWithOwnSignIn
      ? requester?.credentials : params.credentials);
    if (!credentials) return resolved;
    return { ...resolved, readPredecessorHistory: async () => {
      const { readCliAccountPredecessorHistory } = await import('@/api/client/accountKvJsonTransport');
      const historySignal = signal ?? caller.context.signal;
      const historyHome = requester?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl;
      return exchangeAfterHomeReconnect(historyHome === workflowRunServerHttpBaseUrl ? params.workflowHomeReadConnection : undefined,
        historySignal, () => readCliAccountPredecessorHistory({ credentials, serverBaseUrl: historyHome,
        ...(requester ? { admittedCurrentness: requester.accountEncryptionCurrentness } : {}),
        ...(historySignal ? { signal: historySignal } : {}) }));
    } };
  };

  const readWorkflowFeatureDecision = async (signal?: AbortSignal) => {
    const [{ getWorkflowRuntimeFeatureDecision }, { isServerFeaturesProbeRetryable, readServerFeaturesProbeInterruption }] = await Promise.all([import("@/daemon/automation/workflowFeatureGate"), import("@/features/serverFeaturesClient")]);
    const read: { snapshot?: CliServerFeaturesSnapshot; interruption: Error | null } = { interruption: null };
    try {
      await exchangeAfterHomeReconnect(params.workflowHomeReadConnection, signal, async () => {
        read.snapshot = await readServerFeaturesSnapshot();
        read.interruption = readServerFeaturesProbeInterruption(read.snapshot);
        if (read.interruption) throw read.interruption;
      });
    } catch (error) {
      // A Home that cannot be waited for keeps its failed answer as the decision's reason.
      signal?.throwIfAborted();
      if (!read.interruption) throw error;
    }
    const { snapshot } = read;
    return { decision: getWorkflowRuntimeFeatureDecision(resolveCliFeatureDecisionEnvironment(), snapshot),
      retryable: !snapshot || isServerFeaturesProbeRetryable(snapshot), snapshot };
  };
  const prepareNativeGoalOwner = async (signal?: AbortSignal): Promise<void> => {
    const { decision } = await readWorkflowFeatureDecision();
    if (decision.state === 'disabled') return;
    if (decision.state !== 'enabled') throw Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });
    if (!workflowTriggers) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
    await workflowTriggers.removeSessionKeepGoingTriggers({ sessionId: params.sessionId }, {
      surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' }, ...(signal ? { signal } : {}),
    });
  };

  const createOwnedWorkflowExecutor = workflowDefinitions && params.credentials
    ? async (args: Pick<WorkflowActionArgs, 'actionId' | 'context' | 'pluginOrigin'>, combined?: WorkflowCombinedRunStartV1, retainedRequesterContext?: ActionExecutorContext,
      approvalRunCredentials?: ApprovalRunCredentials, pressedRunRead?: CliActionDepsParams['pressedWorkflowRunReadCustody']) => {
      const { pluginOrigin } = args;
      const root = args.context.externalActionExecutionAuthorization;
      const pressed = root && isRestrictedWorkflowStartBindingV1(root.binding) ? root : undefined;
      const definitions = pressed ? createDefinitions(pressed)! : workflowDefinitions;
      const pressedMaterial = readPressedWorkflowMaterial(pressed);
      const pressedCredentials = pressed && bindPressedRestrictedStartToCredentials(params.credentials!,
        pressed.binding.workflowRequesterConfirmation!.runId, pressed.binding.accountId, pressedMaterial?.birth ?? null,
        undefined, pressedMaterial?.signIns ?? readScopedRunSignIns(pressed));

      // Each invocation retains its original proof; concurrent Session calls
      // must never spend another caller's authority through a shared closure.
      // A combined Run spends its retained parent's currentness purpose, not
      // the internal workflow.run.start/wait effect under that parent's proof.
      const encryptionCaller = { actionId: retainedRequesterContext?.externalActionExecutionAuthorization?.binding.actionId
        ?? combined?.parent.actionId ?? args.actionId, context: retainedRequesterContext ?? args.context };
      const requesterAuthorization = args.context.externalActionExecutionAuthorization;
      const admittedRequester = readRequesterAccountActionContext(requesterAuthorization);
      const binding = requesterAuthorization?.binding;
      // A returning Full guest brings their signed requester context, without their Account's private keys.
      const readHeldRunCredentials = binding?.target.kind === 'machine' && 'authentication' in binding
        && binding.accountId !== binding.custodianAccountId && readAdmittedRequesterAccessClassV1(binding) === 'full'
        && admittedRequester?.accountEncryptionCurrentness.mode === 'e2ee' && admittedRequester.credentials.encryption === null
        ? params.workflowRequesterCustody?.readRunCredentials : undefined;
      let keptRunCredentials: { runId: string; credentials: ReturnType<NonNullable<typeof readHeldRunCredentials>> } | undefined;
      const runCredentials = (runId: string) => {
        if (!readHeldRunCredentials) return undefined;
        if (keptRunCredentials?.runId !== runId) keptRunCredentials = { runId, credentials: readHeldRunCredentials(runId) };
        return keptRunCredentials.credentials;
      };
      const combinedRun = args.actionId === 'workflow.run.start' || args.actionId === 'workflow.run.wait'
        || args.actionId === 'workflow.run.invocations.list' ? combined : undefined;
      let combinedRunHost: ReturnType<ReadCombinedRunHostV1> | undefined;
      const readCombinedRunHost: ReadCombinedRunHostV1 = () => combinedRunHost ??= readCurrentMachineInstallation().then(installed =>
        installed && { machineId: installed.machineId, installationId: installed.identity.installationId,
          orchestrationDirectory: configuration.happyHomeDir });
      const workflowRunStorage = pressedRunRead?.storage ?? createWorkflowRunStorage(combinedRun ? { ...combinedRun, context: args.context }
        : combined ? { parent: combined.parent, context: args.context } : args, retainedRequesterContext, readCombinedRunHost, approvalRunCredentials?.token);
      const [{ createWorkflowActionExecutor }, { logger }, { createWorkflowRunActionOwner }, { createCommittedInputTypeDeps }, { doesWorkflowImmediateEligibleStepTargetSession }] = await Promise.all([import("./workflowActionExecutor"), import("@/ui/logger"), import("./workflowRunActions"), import("@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps"), import("@/daemon/workflows/coordinator")]);
      type AdmitProjectInput = Omit<
        Parameters<NonNullable<WorkflowAccountRunActionDeps['admitProjectWorkspace']>>[0],
        'executionTargetKind'
      > & Readonly<{
        executionTargetKind?: Parameters<NonNullable<WorkflowAccountRunActionDeps['admitProjectWorkspace']>>[0]['executionTargetKind'];
      }>;
      const admitProject = async ({ projectTarget, repositorySource, withoutFolder, executionTargetKind, accountId, signal,
        prepareWorkflowStartRepository }:
        AdmitProjectInput): ReturnType<typeof admitWorkflowProjectWorkspace> => {
        const { admitWorkflowProjectWorkspace } = await import("@/daemon/workflows/resolveWorkflowWorkspace");
        const placement = projectTarget.sessionPlacement;
        if (!projectTarget.workspaceRefId && placement?.kind !== 'in_place' && !repositorySource) {
          const scope = args.context.sessionCopyScope;
          const open = params.machineActionDirectTargetTransport?.openSessionCopy;
          return await admitWorkflowProjectWorkspace({ projectTarget, withoutFolder, executionTargetKind, signal,
            ...(scope && binding && open ? { copyPressedProjectFiles: async () => {
              const { prepareEnrolledSessionProjectFiles } = await import('@/session/creation/prepareEnrolledSessionProjectFiles');
              const { directory: targetDirectory } = createManagedSessionDirectories().prepareForCreation({
                sessionCreationTag: JSON.stringify(['workflow-project-files', binding.accountId, scope.creationKey]),
              });
              const result = await prepareEnrolledSessionProjectFiles({ executionTarget: scope.target, targetDirectory, signal,
                sessionCopy: { scope, open: request => open(request, { ...args.context, signal }, scope) } });
              signal?.throwIfAborted();
              if (!result.ok && result.errorCode === 'agent_isolation_unavailable') return { ok: false, code: result.errorCode };
              return result.ok ? { ok: true, directory: result.directory }
                : { ok: false, code: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 };
            } } : {}),
            currentServerProfileId: projectHomeId, resolveCurrentServerId: resolveProjectHomeIdentity, prepareWorkflowStartRepository,
            ...(params.resolveWorkflowRequesterFolder ? { resolveRequesterFolder: (work, scope) =>
              params.resolveWorkflowRequesterFolder!(encryptionCaller.context, work, scope) } : {}) });
        }
        const requester = readRequesterAccountActionContext(args.context.externalActionExecutionAuthorization);
        const credentials = requester?.credentials ?? params.credentials;
        if (!credentials || readAccountIdFromToken(credentials.token) !== accountId) {
          return { ok: false, code: 'workspace_unavailable' };
        }
        // An encrypted guest's folders come with their request; this computer can't open their rows.
        const authorization = args.context.externalActionExecutionAuthorization;
        const rows = authorization?.requesterAccountProjection?.projectRequestRows === undefined ? { credentials }
          : { authorization, effectActionId: args.actionId };
        const currentServerId = await resolveProjectHomeIdentity();
        const { readProjectAccountRows } = await import("@/workspaces/projectAccountRows");
        const readWorkspaceRefs = async (selection: ProjectAccountRowsSelection) =>
          (await runWithServerHttpBaseUrl(requester?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl,
            () => readProjectAccountRows({ ...rows, serverId: params.serverId ?? projectHomeId, signal, selection }))).workspaceRefs;
        return await admitWorkflowProjectWorkspace({ projectTarget, executionTargetKind, accountId, currentServerId, signal,
          currentServerProfileId: projectHomeId,
          resolveWorkspaceRef: async id => (await readWorkspaceRefs({ key: { kind: 'workspace-ref', serverId: currentServerId, id } }))[0] ?? null,
          ...(repositorySource ? { readRepositoryWorkspaceRefs: () => readWorkspaceRefs({ kinds: ['workspace-ref'], serverId: currentServerId }) } : {}),
          restoreManagedWorkspaceSource: async (workspace, scopeSignal) => await params.restoreManagedWorkflowWorkspaceSource?.({
            workspace, requesterAccountId: accountId, signal: scopeSignal,
          }) ?? null,
        });
      };
      /** Nothing was read yet: the refusal names the folder, never a selection inside the Workflow. */
      const workspaceRefusal = (errorCode: string) => Object.assign(new Error('target_unavailable'), { code: 'target_unavailable',
        details: { code: 'target_unavailable', reason: 'workspace_unavailable', errorCode } });
      const openRepository = async (target: Parameters<typeof admitProject>[0]['projectTarget'],
        { workspaceRef, workspaceSource }: Extract<Awaited<ReturnType<typeof admitProject>>, { ok: true }>,
        caller: ActionExecutorContext, ingress?: WorkflowIngressContextV1) => {
        if (!workspaceRef || getPathRemainderWithinBase(target.directory, workspaceRef.rootPath) === null) {
          throw workspaceRefusal('workspace_unavailable');
        }
        const authorization = caller.externalActionExecutionAuthorization;
        const accountId = authorization?.binding.accountId ?? caller.runtimeAccountId ?? caller.expectedAccountId;
        const credentials = params.credentials;
        if (!accountId || (!authorization && (!credentials || readAccountIdFromToken(credentials.token) !== accountId))) {
          throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
        }
        const { serverId, projectKey } = projectWorkspaceRefV1(workspaceRef);
        const workspace = workspaceAddressFromRefV2(workspaceRef);
        const [{ createRepositoryWorkflowDefinitions }, { createProjectSetupTrustClient }] = await Promise.all([
          import('./repositoryWorkflowDefinitions'), import('@/workspaces/projectSetup/projectSetupTrust'),
        ]);
        const trust = createProjectSetupTrustClient({
          ...(authorization ? { authorization } : { credentials }), serverHttpBaseUrl: workflowRunServerHttpBaseUrl,
          // A verified, limited Start can read its own saved Workflow's trust through the daemon's custody.
          ...(authorization && host.sealsWithOwnSignIn && credentials ? { workflowTrustReadCredentials: credentials } : {}),
          effectActionId: args.actionId, signal: caller.signal,
        });
        return createRepositoryWorkflowDefinitions({ context: caller, project: { serverId, projectId: projectKey },
          rootPath: workspaceRef.rootPath, ...(workspace.kind === 'managed' ? { workspace } : {}), trust,
          checkout: { projectKey, workspace }, workspaceSource,
          executeFilesystem: host.executeFilesystem, ingress });
      };
      const openAddressedRepository = async (caller: ActionExecutorContext, ingress?: WorkflowIngressContextV1) => {
        const target = caller.externalActionTarget;
        const accountId = caller.externalActionExecutionAuthorization?.binding.accountId ?? caller.runtimeAccountId ?? caller.expectedAccountId;
        if (target?.kind !== 'machine' || !target.project?.workspaceRefId || !accountId) {
          throw workspaceRefusal('workspace_unavailable');
        }
        const admitted = await admitProject({ projectTarget: target.project, accountId, signal: caller.signal });
        if (!admitted.ok) throw workspaceRefusal(admitted.code);
        return openRepository(target.project, admitted, caller, ingress);
      };
      // One executor serves one authorized request. All restored descriptors in
      // that request share the exact same admitted Project source.
      let restoreManagedProject: ReturnType<typeof admitProject> | undefined;
      const execute = createWorkflowActionExecutor({
        repositoryDefinitions: {
          list: async (caller, ingress) => (await openAddressedRepository(caller, ingress)).list(),
          get: async (workflow, caller, ingress, commit) => {
            const repository = await openAddressedRepository(caller, ingress);
            return commit === undefined ? repository.getEditable(workflow) : repository.getAtCommit(workflow, commit);
          },
          update: async (input, caller, ingress) => (await openAddressedRepository(caller, ingress)).update(input),
        },
        onFailureDiagnostic: diagnostic => logger.infoFile(JSON.stringify(diagnostic)),
        isWorkflowFeatureEnabled: async () => {
          const { decision, retryable, snapshot } = await readWorkflowFeatureDecision(args.context.signal);
          if (decision.state === 'unknown' && retryable) {
            throw Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable',
              failureCause: readActionFailureCauseV1({
                phase: 'workflow.feature.availability', errorClass: 'Error', errorCode: 'storage_unavailable',
                httpStatus: snapshot?.status === 'error' ? snapshot.httpStatus ?? null : null,
                nativeErrorReason: snapshot?.status === 'error' ? snapshot.reason : 'missing',
              }) });
          }
          const refusal = projectWorkflowHomeDisabledActionFailureV1(decision);
          if (refusal) throw createActionExecuteFailureError(refusal);
          return decision.state === 'enabled';
        },
        resolveIngressContext: async (args) => {
          if (args.actionId === 'workflow.run.start') {
            // Admission materializes the current executable catalog. Refuse a
            // non-daemon process before Account/source reads or Run storage.
            const { acquireAuthoritativePluginRuntimeRegistryLease } = await import("@/plugins/runtime/reload/runtimeLease");
            const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
            await lease.release();
          }
          return await resolveWorkflowIngressContext(args.context);
        },
        resolveTargetValidation: async (args) => {
          const { listCurrentAccountMachines } = await import("@/api/machine/resolveCurrentAccountMachineTarget");
          const machines = await listCurrentAccountMachines({
            token: params.token,
            ...(params.serverHttpBaseUrl ? { serverHttpBaseUrl: params.serverHttpBaseUrl } : {}),
            ...(args.context.signal ? { signal: args.context.signal } : {}),
          });
          const target = resolveExplicitSessionSpawnMachineTarget({
            machineId: args.input.target?.machineId,
            machines: machines.map((machine) => ({ machineId: machine.id })),
          });
          if (target.kind === 'resolved') return { targetValidation: 'checked' as const };
          return {
            targetValidation: 'unavailable' as const,
            targetIssues: [{
              code: 'target_unavailable' as const,
              path: '/target/machineId',
              message: 'The requested Workflow target is unavailable.',
              severity: 'error' as const,
            }],
          };
        },
        definitions,
        ...(workflowTriggers ? { triggers: workflowTriggers } : {}),
        runs: (() => {
          const sessionRequester = params.requesterSessionBootstrap;
          const readSessionRequesterCustody = async (requester: NonNullable<typeof sessionRequester>) =>
            (await import('@/daemon/workflows/requesterCustody')).createWorkflowSessionRequesterCustody(configuration.happyHomeDir, requester);
          const leadMetadataAuthority = (accountId: string, context: ActionExecutorContext) => {
            const authorization = context.externalActionExecutionAuthorization;
            const requester = readRequesterAccountActionContext(authorization);
            // A signed edit needs the admitted requester's own Account custody to open and write its Lead.
            const credentials = requester?.credentials ?? (authorization || context.externalActionCredential ? undefined : params.credentials);
            if (!credentials || readAccountIdFromToken(credentials.token) !== accountId
              || (authorization && (authorization.binding.accountId !== accountId || !isSameActionHomeId(authorization.binding.serverIdentityId)))
              || (context.serverId && !isSameActionHomeId(context.serverId))) return null;
            const isCurrent = async () => requester ? await requester.isCurrent() : await params.isCredentialCurrent?.() ?? true;
            return { credentials, isCurrent, serverHttpBaseUrl: requester?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl };
          };
          const owner = createWorkflowRunActionOwner({
          ...(host.listContributedActionDefinitions ? { listContributedActionDefinitions: host.listContributedActionDefinitions } : {}),
          ...(combinedRun ? { readCombinedRunHost } : {}),
          ...(!pressed && roleArtifactStore ? { isWorkflowSharedWithTeam: roleArtifactStore.isSharedWithTeam } : {}),
          approveRepositoryReview: async (review, context) => {
            const approval = context.presentUserApproval;
            if (!review.trust || approval?.actionId !== WORKFLOW_RUN_START_ACTION_ID_V1) return;
            const reviewer = context.approvedActionReplay?.repositoryWorkflowDecisionAuthorization;
            if (reviewer ? !approval.artifactId || reviewer.binding.serverIdentityId !== review.trust.project.serverId
              : !isPresentUserHostInvocation(context) && !isHomeAdmittedPresentUserHostInvocation(context, WORKFLOW_RUN_START_ACTION_ID_V1)) return;
            const authorization = reviewer ?? context.externalActionExecutionAuthorization;
            if (authorization && readsOnlyNamedContentV1(authorization.binding)) return;
            const { createProjectSetupTrustClient } = await import('@/workspaces/projectSetup/projectSetupTrust');
            const trust = createProjectSetupTrustClient({ ...(authorization ? { authorization } : { credentials: params.credentials }),
              serverHttpBaseUrl: workflowRunServerHttpBaseUrl,
              effectActionId: authorization?.binding.actionId ?? WORKFLOW_RUN_START_ACTION_ID_V1, signal: context.signal });
            const reviewedDigestsByPath = Object.fromEntries(review.files.filter(file => file.consent !== 'trusted')
              .map(file => [file.path, file.digest]));
            // A concurrent trust edit leaves the next Start asking for review; the person's admitted Run is still exact.
            await trust.approveReviewedEffect({ purpose: PROJECT_WORKFLOW_TRUST_PURPOSE_V1, snapshot: review.trust,
              reviewedDigestsByPath, authority: 'present_user', ...(reviewer ? { approvalArtifactId: approval.artifactId } : {}) }).catch(() => undefined);
          },
          ...(host.nativeAccount ? { nativeAccount: host.nativeAccount } : {}),
          ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
          ...(params.runtimeActionMachineId && params.externalActionMachineInstallationId ? { hostExecutionTarget: {
            machineId: params.runtimeActionMachineId, installationId: params.externalActionMachineInstallationId,
          } } : {}),
          keepRunFollowUpContent: admitted => keepRunFollowUpContent(params.runtimeActionMachineId, admitted),
          // A Session's Run keeps acting with that Session's admitted requester after its Turn ends.
          ...(params.workflowRequesterCustody ? { workflowRequesterCustody: params.workflowRequesterCustody }
            : sessionRequester ? { workflowRequesterCustody: {
              retain: async scope => await (await readSessionRequesterCustody(sessionRequester)).retain(scope),
              retire: async (scope, options) => await (await readSessionRequesterCustody(sessionRequester)).retire(scope, options),
            } } : {}),
          resolveServerProfileScopeId: identifier => isSameActionHomeId(identifier) ? actionHomeId : null,
          canLiftWorkCapacityShare: async ({ originSessionId, accountId, context }) => {
            const authority = leadMetadataAuthority(accountId, context);
            if (!authority || !await authority.isCurrent()) return false;
            const { resolveSessionTransportContext } = await import('@/session/services/resolveSessionTransportContext');
            const session = await runWithServerHttpBaseUrl(authority.serverHttpBaseUrl, () => resolveSessionTransportContext({
              reason: 'session-control', usage: 'owner-read', exact: true, idOrPrefix: originSessionId,
              credentials: authority.credentials, signal: context.signal,
            }));
            if (!session.ok || session.sessionId !== originSessionId || session.rawSession.id !== originSessionId
              || readSessionAccessProjectionRoleV1(session.rawSession) !== 'owner') return false;
            const metadata = session.historyView?.ownerMetadata;
            return !!metadata && typeof readSessionWorkCapacityV1(metadata)?.limit !== 'number' && await authority.isCurrent();
          },
          updateWorkCapacityMetadata: async ({ originSessionId, accountId, context, update }) => {
            const authority = leadMetadataAuthority(accountId, context);
            if (!authority || !await authority.isCurrent()) return false;
            const { updateSessionMetadataForTarget } = await import('@/session/services/updateSessionMetadataForTarget');
            const result = await runWithServerHttpBaseUrl(authority.serverHttpBaseUrl, () => updateSessionMetadataForTarget({
              credentials: authority.credentials, idOrPrefix: originSessionId, expectedSessionId: originSessionId,
              updater: update, currentness: { signal: context.signal, verifyCurrent: authority.isCurrent },
            }));
            if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });
            return true;
          },
          resolveDiscussionOrigin: async ({ origin, context }) => {
            const [{ readRequesterAccountActionContext }, { resolveWorkflowDiscussionOrigin }] = await Promise.all([import("@/daemon/sessionEncryption/requesterAccountActionContext"), import("@/daemon/workflows/workflowDiscussion")]);
            const requester = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
            const credentials = requester?.credentials ?? params.credentials;
            if (!credentials || context.externalActionExecutionAuthorization && !requester) {
              throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
            }
            if (requester && !await requester.isCurrent()) throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
            const discussionAction = createDiscussionActionDeps({ credentials,
              serverId: projectHomeId, serverHttpBaseUrl: requester?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl,
              ...(params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}),
              ...(params.externalActionMachineRequestPrivateKey ? { externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey } : {}),
              ...(params.externalActionMachineInstallationId ? { externalActionMachineInstallationId: params.externalActionMachineInstallationId } : {}),
              ...(params.resolveServerFeaturesSnapshot ? { resolveServerFeaturesSnapshot: params.resolveServerFeaturesSnapshot } : {}),
            }).discussionAction!;
            const result = await resolveWorkflowDiscussionOrigin({ origin,
              context: { ...context, ...(!context.serverIdentityId && params.serverIdentityId ? { serverIdentityId: params.serverIdentityId } : {}) },
              discussionAction, signal: context.signal }).catch(error => {
              context.signal?.throwIfAborted();
              const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
              if (code === 'workflow_discussion_context_unavailable') {
                throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
              }
              throw error;
            });
            if (requester && !await requester.isCurrent()) throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
            return result;
          },
          resolveRunReportPolicy: async ({ context }) => {
            const requester = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
            const binding = context.externalActionExecutionAuthorization?.binding;
            if (!requester && (pressed || binding && binding.accountId !== binding.custodianAccountId)) {
              return DEFAULT_SESSION_FOLLOW_CREATION_POLICIES_V1.runReportPolicy;
            }
            const { createSessionRunReportPolicyReader } = await import("@/api/sessionFollowCreationPreferences");
            const credentials = requester?.credentials ?? params.credentials;
            const accountId = context.externalActionExecutionAuthorization?.binding.accountId
              ?? (credentials ? readAccountIdFromToken(credentials.token) : null);
            if (!accountId || context.externalActionCredential && !requester) {
              throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
            }
            return await createSessionRunReportPolicyReader({ serverId: projectHomeId,
              serverHttpBaseUrl: requester?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl,
              accountId, readCredentials: async () => credentials ?? null,
              isCurrent: requester ? () => requester.isCurrent() : () => params.isCredentialCurrent?.() ?? true,
            })(context.signal);
          },
          resolveAgentStartContext,
          sessionList,
          sessionRead,
          inputTypeDeps: createCommittedInputTypeDeps(),
          resolveMaterializationContext: async (args, target, readAgentStartContext) => {
            if (pressedCredentials) {
              const transport = params.machineActionDirectTargetTransport;
              if (!transport) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
              const materialize = createRestrictedWorkflowMaterializationHostV1({ credentials: pressedCredentials,
                machineTransport: transport, serverId: projectHomeId, serverIdentityId: params.serverIdentityId,
                serverHttpBaseUrl: workflowRunServerHttpBaseUrl,
                ...(params.externalActionMachineInstallationId ? { externalActionMachineInstallationId: params.externalActionMachineInstallationId } : {}),
                ...(params.externalActionMachineRequestPrivateKey ? { externalActionMachineRequestPrivateKey: params.externalActionMachineRequestPrivateKey } : {}),
                originSession: { caller: { ...args.context,
                  defaultSessionId: args.context.defaultSessionId ?? params.sessionId,
                  externalActionExecutionAuthorization: args.context.externalActionExecutionAuthorization ?? pressed } },
                readHostActionContract: createWorkflowHostActionContractReader({ ...params, credentials: pressedCredentials }, host.readLocalActionSpec),
                readWorkflowDefinition: (ref, signal) => resolveWorkflowDefinitionRefV1(formatWorkflowDefinitionRefV1(ref), {
                  readPluginWorkflows: definitions.readPluginWorkflows,
                  readArtifact: (definitionId, readSignal) => definitions.read({ definitionId, signal: readSignal, requireAccountAuthorship: true }),
                  ...(signal ? { signal } : {}),
                }),
              });
              return await materialize({ ...target, signal: args.context.signal });
            }
            if (!resolveWorkflowMaterializer) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
            const startTarget = { ...target, signal: args.context.signal, originSession: { caller: args.context },
              ...(resolveHostStampedAuthority(args.context) === 'account_automation' ? { requireAccountAuthorship: true as const } : {}) };
            const observe = async () => {
              if (pluginOrigin) {
                return resolveWorkflowMaterializer({ ...startTarget,
                  originSession: { caller: args.context, observation: pluginOrigin.authorized },
                  roleSelection: projectWorkflowConversationRoleSelection(pluginOrigin.conversation, target.machineId) });
              }
              // A global plugin Action has a selected workspace but no Session whose role defaults it can inherit.
              if (args.context.surface !== 'agent'
                && (!args.context.actionCaller || args.context.actionCaller.kind === 'host'
                  || (args.context.actionCaller.kind === 'plugin' && !args.context.defaultSessionId))) {
                if (!args.context.defaultSessionId) return await resolveWorkflowMaterializer(startTarget);
                const sessionId = args.context.defaultSessionId;
                return await resolveWorkflowMaterializer({ ...startTarget,
                  roleSelection: async () => {
                    const { resolveWorkflowSessionConversation } = await import("@/daemon/workflows/invocationRecoveryObserver");
                    const requester = readRequesterAccountActionContext(args.context.externalActionExecutionAuthorization);
                    const credentials = requester?.credentials ?? params.credentials;
                    if (!credentials || args.context.externalActionCredential && !requester) {
                      throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
                    }
                    const origin = await runWithServerHttpBaseUrl(requester?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl,
                      () => resolveWorkflowSessionConversation({ credentials, sessionId,
                        ...(args.context.signal ? { signal: args.context.signal } : {}),
                      }));
                    if (!origin || requester && !await requester.isCurrent()) {
                      throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
                    }
                    return projectWorkflowConversationRoleSelection(origin, target.machineId);
                  } });
              }
              return resolveWorkflowMaterializer({ ...startTarget,
                roleSelection: async () => {
                  const metadata = await readCurrentSessionMetadata();
                  const startContext = await readAgentStartContext();
                  if (startContext && 'ok' in startContext) throw createActionExecuteFailureError({
                    ...startContext,
                    effectAttempted: false,
                    failureCause: { phase: WORKFLOW_RUN_START_ACTION_ID_V1, errorClass: 'Error', errorCode: startContext.errorCode,
                      nativeErrorReason: startContext.details.reason, httpStatus: null },
                  });
                  const baseline = startContext?.baseline;
                  const configuration = baseline?.configuration;
                  const model = configuration?.modelSelection;
                  return projectWorkflowOriginRoleSelection({
                    machineId: baseline?.machineId,
                    agentTarget: configuration?.agentTarget,
                    sessionRoles: readSessionRolesV1(metadata) ?? undefined,
                    botSettings: startContext?.botSettings,
                    profileId: configuration?.profileId || undefined,
                    connectedServices: configuration?.connectedServices,
                    model: model && ('ref' in model ? model.ref : model),
                    teamModelSelection: baseline?.appliedTeamModelSelection,
                  }, target.machineId);
                },
              });
            };
            const { observeForRunStart } = await import("@/daemon/workflows/missingAgentInstall");
            return await observeForRunStart({ observe, machineId: target.machineId, admitted: false,
              transport: params.machineActionDirectTargetTransport ?? null,
              owner: async () => {
                const accountId = args.context.externalActionExecutionAuthorization?.binding.accountId ?? actorAccountId;
                return params.credentials && accountId && accountId === actorAccountId ? { credentials: params.credentials, accountId,
                  serverHttpBaseUrl: workflowRunServerHttpBaseUrl, homeId: await resolveProjectHomeIdentity() } : null;
              },
              ...(args.context.signal ? { signal: args.context.signal } : {}) });
          },
          doesImmediateEligibleStepTargetSession: doesWorkflowImmediateEligibleStepTargetSession,
          resolveAccountId: async (signal) => {
            const boundAccountId = pressedRunRead?.accountId ?? args.context.externalActionExecutionAuthorization?.binding.accountId;
            if (boundAccountId) return boundAccountId;
            const token = approvalRunCredentials?.token ?? params.token;
            const tokenAccountId = token ? readAccountIdFromToken(token) : null;
            if (tokenAccountId) return tokenAccountId;
            const { fetchChangesAccountId } = await import("@/api/changes");
            return await fetchChangesAccountId({
              token,
              serverHttpBaseUrl: workflowRunServerHttpBaseUrl,
              ...(signal ? { signal } : {}),
            });
          },
          storage: workflowRunStorage,
          definitions,
          acquireWorkflowPlacement: params.acquireWorkflowPlacement,
          readPluginWorkflows: definitions.readPluginWorkflows,
          resolveEncryption: pressedRunRead?.resolveEncryption ?? (signal => resolveWorkflowRunEncryption(encryptionCaller, signal, approvalRunCredentials)),
          ...(readHeldRunCredentials ? { resolveAcceptedRunEncryption: async (runId, signal) =>
            resolveWorkflowRunEncryption(encryptionCaller, signal, approvalRunCredentials ?? await runCredentials(runId)),
          } : {}),
          observeRecovery: async ({ run, index, progress, readRetainedSessionSelection, includeRequesterFailureCause, signal }) => {
            const { findCommittedWorkflowStartupSession, observeWorkflowInvocationRecoveryEvidence } = await import("@/daemon/workflows/invocationRecoveryObserver");
            const { resolveWorkflowAuthorizedSession } = await import("@/daemon/workflows/authorizedSession");
            const { context } = encryptionCaller;
            const authorization = context.externalActionExecutionAuthorization;
            const requester = readRequesterAccountActionContext(authorization);
            const credentials = await runCredentials(run.id) ?? requester?.credentials ?? params.credentials;
            const accountId = credentials && readAccountIdFromToken(credentials.token);
            const expectedAccountId = authorization?.binding.accountId ?? context.runtimeAccountId ?? context.expectedAccountId ?? accountId;
            const serverHttpBaseUrl = requester?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl;
            const observesSession = progress.execution?.kind === 'session' || progress.workspace?.sessionCreationKey !== undefined;
            if (observesSession && (!accountId || accountId !== expectedAccountId)) {
              return { activity: 'unknown', canReattach: false, canContinueConversation: false };
            }
            return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => observeWorkflowInvocationRecoveryEvidence({
            runId: run.id, invocationRecordId: index.id, credentials: credentials!, machineId: run.machineId, progress, readRetainedSessionSelection,
            ...(requester ? { operationContext: requester.savedSecretOperationContext } : {}),
            ...(includeRequesterFailureCause ? { includeRequesterFailureCause } : {}),
            serverIdentityId: context.serverIdentityId ?? params.serverIdentityId,
            findStartupSession: async identity => await findCommittedWorkflowStartupSession({
              ...identity, credentials: credentials!, serverId: params.serverId ?? projectHomeId,
            }),
            inspectContinuation: async (machineId, input) => {
              if (!credentials || !accountId || accountId !== expectedAccountId) return;
              const provenance = readAuthTokenProvenance(decodeJwtPayload(credentials.token), { allowLegacyHome: true })?.provenance.kind;
              if (provenance !== 'account' && provenance !== 'terminal') return;
              const actionId = SESSION_CONTINUATION_INSPECT_ACTION_ID_V1;
              const target = { kind: 'machine' as const, machineId };
              const serverIdentityId = context.serverIdentityId ?? params.serverIdentityId;
              const invocation = projectExternalActionRequesterInvocationV1({ actionId, context,
                account: { accountId, serverId: context.serverId ?? projectHomeId, ...(serverIdentityId ? { serverIdentityId } : {}) },
                target, authentication: { kind: provenance } });
              if (!invocation) return;
              const { dispatchOriginalAccountAction } = await import('@/api/externalActionExecutionAuthorization');
              const result = await dispatchOriginalAccountAction({ actionId, input, requestId: randomUUID(), credentials,
                target, authority: invocation.authority, invocation,
                serverHttpBaseUrl,
                ...(serverIdentityId ? { serverIdentityId } : {}),
                ...(requester ? { isCurrent: requester.isCurrent } : params.isCredentialCurrent ? { isCurrent: params.isCredentialCurrent } : {}),
                ...(signal ? { signal } : {}) });
              return result?.ok ? result.result : undefined;
            },
            getApproval: async artifactId => ({ artifactId,
              request: await readApprovalForObservation(artifactId) }),
            getOperation: async (operation) => await callMachineAction({ serverId: operation.serverId,
              machineId: operation.machineId, method: ACTION_OPERATION_RPC_METHODS_V2.get,
              request: { operationId: operation.operationId }, exactMachine: true, ...(signal ? { signal } : {}) }),
            getRun: async (request, scope) => {
              if (!scope) {
                if (run.machineId === null) return;
                return await callDetachedExecutionRunRpc(null, SESSION_RPC_METHODS.EXECUTION_RUN_GET,
                  request, detachedRunObservationOptions(run.machineId, context, signal));
              }
              if (!credentials || !accountId || accountId !== expectedAccountId || scope.machineId === null) return;
              const { machineId, sessionId } = scope;
              if (sessionId === null) {
                if (params.machineActionDirectTargetTransport?.machineId === machineId
                  || credentials === params.credentials) {
                  return await callDetachedExecutionRunRpc(null, SESSION_RPC_METHODS.EXECUTION_RUN_GET,
                    request, detachedRunObservationOptions(machineId, context, signal));
                }
                const { callExactMachineRpc } = await import("@/session/transport/rpc/machineRpc");
                return await callExactMachineRpc({ credentials, machineId, method: SESSION_RPC_METHODS.EXECUTION_RUN_GET,
                  request, ...(signal ? { signal } : {}) });
              }
              const session = await resolveWorkflowAuthorizedSession({ credentials, sessionId, machineId, signal });
              if (!session) return;
              const { getExecutionRun } = await import("@/session/services/executionRuns");
              const observed = await getExecutionRun({ ...session.target, token: credentials.token, sessionId,
                requesterAccountId: accountId, request, signal });
              return observed.ok ? observed.data : undefined;
            },
            getWorkflow: async runId => await owner.execute({ actionId: 'workflow.run.get', input: { runId, includeUsage: false },
              context: { ...args.context, ...(signal ? { signal } : {}) } }),
            ...(signal ? { signal } : {}),
          }));
          },
          reattachInvocation: async ({ run, index, signal }) => {
            const { machineId } = run;
            // Only the Machine that ran an invocation can observe it again.
            if (machineId === null) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
            const census = WorkflowRunRecipientCensusResponseV1Schema.parse(await workflowRunStorage.execute({
              operation: 'run-key.census', runId: run.id,
            }, signal ? { signal } : {}));
            const heldCredentials = await runCredentials(run.id);
            const resolved = await resolveWorkflowRunDataKeyV1({
              encryption: await resolveWorkflowRunEncryption(encryptionCaller, signal, heldCredentials), census,
            });
            if (resolved.kind !== 'available') throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
            const [{ createWorkflowInvocationRecoveryFactWriter }, { createWorkflowRunReviewEntryNotificationHandler }, { createWorkflowRunPushNotificationClient }, { createWorkflowInvocationRecoveryObserver, findCommittedWorkflowStartupSession }] = await Promise.all([import("@/daemon/workflows/recovery"), import("@/notifications/activity/dispatchWorkflowRunUpdateNotification"), import("@/daemon/workflows/production"), import("@/daemon/workflows/invocationRecoveryObserver")]);
            const { createWorkflowStepReportPreparation, createWorkflowStepReportPublication } = await import("@/daemon/workflows/workflowStepReports");
            const reportCredentials = heldCredentials ?? params.credentials;
            const writer = createWorkflowInvocationRecoveryFactWriter({ accountId: census.ownerAccountId, run, expectedRevision: run.revision,
              encryption: resolved.encryption,
              ...(reportCredentials ? { prepareStepReport: createWorkflowStepReportPreparation(createWorkflowStepReportPublication({
                accountId: census.ownerAccountId, credentials: reportCredentials, machineId,
                serverId: params.serverId ?? projectHomeId, serverIdentityId: params.serverIdentityId,
                serverHttpBaseUrl: workflowRunServerHttpBaseUrl,
                admitRequesterArtifactCheckout: params.admitRequesterArtifactCheckout,
              })) } : {}),
              onReviewEntered: createWorkflowRunReviewEntryNotificationHandler({
                operationContext: params.savedSecretOperationContext,
                expoPushSender: createWorkflowRunPushNotificationClient({ token: params.token, encryption: params.credentials?.encryption ?? null }),
              }),
              storage: { execute: async (operation, options) => await workflowRunStorage.execute(operation, {
                ...options, publisherMachineId: machineId,
              }) },
              ...(signal ? { signal } : {}),
            });
            const invocation = await writer.readInvocation(index.id);
            if (!invocation || invocation.index.attempt !== index.attempt || invocation.index.lifecycle !== index.lifecycle) {
              throw Object.assign(new Error('workflow_invocation_fact_conflict'), { code: 'workflow_invocation_fact_conflict' });
            }
            const requester = readRequesterAccountActionContext(encryptionCaller.context.externalActionExecutionAuthorization);
            const credentials = heldCredentials ?? requester?.credentials ?? params.credentials;
            if (!credentials) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
            const observe = createWorkflowInvocationRecoveryObserver({ credentials, machineId,
              serverIdentityId: encryptionCaller.context.serverIdentityId ?? params.serverIdentityId,
              nativeActionOperations: {
                findSession: async identity => readAccountIdFromToken(credentials.token) === census.ownerAccountId
                  ? runWithServerHttpBaseUrl(requester?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl, () => findCommittedWorkflowStartupSession({
                    ...identity, credentials, serverId: params.serverId ?? projectHomeId,
                  })) : null,
                get: async (operation, observationSignal) => await callMachineAction({ serverId: operation.serverId,
                  machineId: operation.machineId, method: ACTION_OPERATION_RPC_METHODS_V2.get,
                  request: { operationId: operation.operationId }, exactMachine: true, ...(observationSignal ? { signal: observationSignal } : {}) }),
                cancel: async () => { throw Object.assign(new Error('workflow_observation_only'), { code: 'workflow_observation_only' }); },
                wait: async () => { throw Object.assign(new Error('workflow_observation_only'), { code: 'workflow_observation_only' }); },
              },
              nativeActionRuns: {
                get: async (runId, observationSignal) => await callDetachedExecutionRunRpc(null, SESSION_RPC_METHODS.EXECUTION_RUN_GET,
                  { runId, includeStructured: true }, detachedRunObservationOptions(machineId, args.context, observationSignal)),
                stop: async () => { throw Object.assign(new Error('workflow_observation_only'), { code: 'workflow_observation_only' }); },
                wait: async () => { throw Object.assign(new Error('workflow_observation_only'), { code: 'workflow_observation_only' }); },
              },
              nativeActionWorkflows: {
                get: async (runId, observationSignal, includeUsage = false) => await owner.execute({ actionId: 'workflow.run.get', input: { runId, includeUsage },
                  context: { ...args.context, ...(observationSignal ? { signal: observationSignal } : {}) } }),
                cancel: async () => { throw Object.assign(new Error('workflow_observation_only'), { code: 'workflow_observation_only' }); },
                wait: async () => { throw Object.assign(new Error('workflow_observation_only'), { code: 'workflow_observation_only' }); },
              },
              actionExecutor: { execute: async (actionId, request, context) => {
                // This port is intentionally read-only: observation reattach
                // cannot reach the stop/send/start/resume effects.
                if (actionId === 'approval.request.get' && 'artifactId' in request) return { ok: true,
                  result: { artifactId: request.artifactId,
                    request: await readApprovalForObservation(request.artifactId) } };
                if (actionId !== 'execution.run.get' || !('runId' in request)) return { ok: false, errorCode: 'workflow_observation_only' };
                const native = await callDetachedExecutionRunRpc(null, SESSION_RPC_METHODS.EXECUTION_RUN_GET,
                  { runId: request.runId, includeStructured: false },
                  detachedRunObservationOptions(machineId, args.context, context.signal));
                return { ok: true, result: native };
              } },
            });
            const observation = await observe({ run, index: invocation.index, progress: invocation.progress, terminalParent: false,
              ...(invocation.progress.execution?.kind === 'action'
                ? { frozenActionContract: await writer.resolveFrozenActionContract(invocation) } : {}),
              cancellationRequested: invocation.index.lifecycle === 'cancel_requested', observationOnly: true,
              ...(signal ? { signal } : {}),
            });
            await writer.commitObservation(invocation, observation);
          },
          admitProjectWorkspace: async input => {
            const admitted = await admitProject(input);
            if (!admitted.ok) return admitted;
            const openRepositoryForRun = (ingress?: WorkflowIngressContextV1) =>
              openRepository(input.projectTarget, admitted, args.context, ingress);
            return { ok: true, prepareWorkspace: admitted.prepare, openRepository: openRepositoryForRun,
              ...(admitted.workspaceRef ? { checkoutRootPath: admitted.workspaceRef.rootPath } : {}) };
          },
          restoreWorkspace: async (workspace, accepted) => {
            const { restoreRecordedWorkflowWorkspace } = await import("@/daemon/workflows/resolveWorkflowWorkspace");
            const placement = accepted?.workspaceTarget.sessionPlacement;
            if (!accepted || placement?.kind !== 'in_place') return await restoreRecordedWorkflowWorkspace({ workspace });
            const admitted = await (restoreManagedProject ??= admitProject({
              projectTarget: { ...accepted.workspaceTarget.project, sessionPlacement: placement },
              executionTargetKind: accepted.executionTargetKind, accountId: accepted.accountId, signal: accepted.signal }));
            if (!admitted.ok || !admitted.workspaceSource) return { ok: false, code: 'workflow_workspace_restore_unavailable' };
            const { runWithWorkspaceSourceDemand } = await import("@/workspaces/source/workspaceSource");
            return await runWithWorkspaceSourceDemand(admitted.workspaceSource, () => restoreRecordedWorkflowWorkspace({ workspace }));
          },
          ...(params.workflowAcceptedAuthorizationCurrentness
            ? { isAcceptedAuthorizationCurrent: params.workflowAcceptedAuthorizationCurrentness }
            : {}),
          });
          return combinedRun ? { execute: (request, ingress) => {
            if (request.actionId === 'workflow.run.start') {
              return owner.startCombined({ ...combinedRun, start: request.input, context: request.context }, ingress);
            }
            if (request.actionId === 'workflow.run.invocations.list') {
              return owner.readCombinedInvocations({ ...combinedRun, context: request.context }, request, ingress);
            }
            return owner.execute(request, ingress);
          },
            waitCombinedAction: (request, ingress) => owner.waitCombined({ ...combinedRun,
              context: request.context }, ingress, request.input.runId),
          } satisfies Parameters<typeof createWorkflowActionExecutor>[0]['runs'] : owner;
        })(),
      });
      return execute;
    }
    : null;
  const ownedWorkflowAction = createOwnedWorkflowExecutor
    ? async (args: WorkflowActionArgs, combined?: WorkflowCombinedRunStartV1) => {
      const caller = args.context.actionCaller;
      const runId = args.context.executionRunWorkflowRunId;
      if (!combined && runId
        && (args.actionId === 'workflow.run.get' || args.actionId === 'workflow.run.invocations.list')
        && typeof args.input === 'object' && args.input !== null && 'runId' in args.input && args.input.runId === runId) {
        const invocationScopeRead = caller?.kind === 'workflowRun' && caller.runId === runId;
        const admittedReview = invocationScopeRead && readAcceptedLimitedTokenReviewWorkflow(args.context);
        const pressedRunRead = invocationScopeRead && params.pressedWorkflowRunReadCustody?.runId === runId
          ? params.pressedWorkflowRunReadCustody : undefined;
        const credentials = admittedReview ? params.installedCredentials ?? params.credentials
          : args.context.approvedActionReplay ? params.readWorkflowApprovalRunCredentials?.(args.context) : undefined;
        if (credentials || pressedRunRead) {
          // The effect keeps its original proof. Internal scope reads open the exact accepted Run with its Account custody.
          const { externalActionExecutionAuthorization: _effect, externalActionTarget: _target, ...context } = args.context;
          const read = { ...args, context };
          return (await createOwnedWorkflowExecutor(read, undefined, undefined, credentials, pressedRunRead))(read);
        }
      }
      return (await createOwnedWorkflowExecutor(args, combined))(args);
    }
    : null;
  const workflowAction: ActionExecutorDeps['workflowAction'] | null = params.workflowAction ?? ownedWorkflowAction;
  const startCombinedWorkflow: CliWorkflowFamily['startCombinedWorkflow'] = async request => {
    if (!ownedWorkflowAction) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    return ownedWorkflowAction({ actionId: 'workflow.run.start', input: request.start, context: accountCallerContext(request.context) }, request);
  };
  const waitForCombinedWorkflow: CliWorkflowFamily['waitForCombinedWorkflow'] = async (request, runId) => {
    if (!createOwnedWorkflowExecutor) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    const watched = { ...request, context: watchAcceptedRunContext(request.context, params.token) };
    const args: WorkflowActionExecuteArgs<'workflow.run.wait'> = { actionId: 'workflow.run.wait',
      input: { runId, conditions: ['terminal'] }, context: accountCallerContext(watched.context) };
    return (await createOwnedWorkflowExecutor(args, watched)).waitCombined(args);
  };
  const readCombinedWorkflowInvocations: CliWorkflowFamily['readCombinedWorkflowInvocations'] = async (request, read) => {
    if (!ownedWorkflowAction) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    return ownedWorkflowAction({ ...read, context: accountCallerContext(request.context) }, request);
  };
  const resolveWorkflowActionArgs = async (args: Parameters<NonNullable<ActionExecutorDeps['workflowAction']>>[0]) => {
        // A Machine/Account host's bound id is not a Workflow origin Session.
        // Keep Session identity explicit at ingress; only enrich Account identity.
        let context = accountCallerContext(args.context);
        const originSessionId = normalizeStringValue(context.defaultSessionId);
        if (args.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && context.surface === 'plugin'
          && context.actionCaller?.kind === 'plugin' && originSessionId) {
          const target = context.externalActionTarget;
          const authorization = context.externalActionExecutionAuthorization;
          const explicitTarget = target?.kind === 'machine' ? target : undefined;
          // A contributed child keeps the parent's requester and routing proof.
          // Only the child Project is derived from the exact Session origin.
          if ((authorization && authorization.binding.actionId !== ACTION_INVOKE_ACTION_ID_V1 && !explicitTarget?.project)
            || (target?.kind === 'session' && target.sessionId !== originSessionId)) {
            return actionStartTargetUnavailableV1(context, 'workflow_owner', 'target_binding_mismatch');
          }
          // A root admitted without content custody says so; the Start must read the encrypted origin Session.
          const contentRefusal = authorization ? readSignedRequesterContentRefusal(authorization) : undefined;
          if (contentRefusal) return contentRefusal;
          // Requester custody is chosen once from the admitted root: a Session root keeps its
          // carrier; an API-token root spends its admitted token projection through signed Home reads.
          const tokenRoot = authorization && 'credentialId' in authorization.binding ? authorization : undefined;
          const tokenHttp = tokenRoot?.requesterHttpProjection;
          const tokenContent = tokenRoot && tokenHttp ? requireSignedRequesterAccountContentCredentials(tokenRoot) : undefined;
          if (tokenContent && !tokenContent.ok) {
            throw createActionExecuteFailureError({ ...tokenContent, effectAttempted: false });
          }
          // The token's own signed projection signs the origin read, once here; never the installed custodian.
          const tokenHeaders = tokenRoot && tokenHttp && tokenContent?.ok
            ? await signTokenOriginSessionReads(tokenHttp, tokenRoot.binding.actionId, originSessionId, context.signal) : undefined;
          const custody = tokenHttp && tokenContent?.ok && tokenHeaders ? { credentials: tokenContent.credentials,
            serverHttpBaseUrl: tokenHttp.serverHttpBaseUrl, isCurrent: () => tokenHttp.isCurrent(),
            resolveAuthorizationHeaders: (request: Readonly<{ method: 'GET' | 'POST'; path: string }>) =>
              request.method === 'GET' ? tokenHeaders.get(request.path) ?? null : null }
            : tokenHttp ? undefined : readRequesterAccountActionTransportContext(authorization);
          const credentials = custody?.credentials ?? params.credentials;
          const unavailable = () => actionStartTargetUnavailableV1(context, 'workflow_owner', 'caller_workspace_unavailable');
          if (!credentials || ((authorization || context.externalActionCredential) && !custody)
            || (context.serverId && !isSameActionHomeId(context.serverId))) return unavailable();
          const { resolveWorkflowSessionConversation, consumeVerifiedWorkflowSessionAuthorization } =
            await import('@/daemon/workflows/invocationRecoveryObserver');
          const pluginOrigin = await runWithServerHttpBaseUrl(custody?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl,
            () => resolveWorkflowSessionConversation({ credentials, sessionId: originSessionId, signal: context.signal,
              ...(custody && 'resolveAuthorizationHeaders' in custody
                ? { resolveAuthorizationHeaders: custody.resolveAuthorizationHeaders } : {}) }));
          if (!pluginOrigin || (custody && !await custody.isCurrent())) return unavailable();
          const origin = consumeVerifiedWorkflowSessionAuthorization(pluginOrigin, {
            credentials, sessionId: originSessionId, machineId: pluginOrigin.machineId,
          });
          if (origin?.target.rawSession.effectiveAccess?.level !== 'owner') return unavailable();
          const projectTarget = projectCliSessionWorkflowTarget({ ...pluginOrigin, metadata: origin.metadata }, explicitTarget);
          if (!projectTarget?.project) return unavailable();
          return { ...args, context: authorization
            ? { ...context, workflowStartProject: projectTarget.project }
            : { ...context, externalActionTarget: projectTarget }, pluginOrigin: { conversation: pluginOrigin, authorized: origin } };
        }
        const isTrustedCallingSession = normalizeStringValue(args.context.defaultSessionId) === normalizeStringValue(params.sessionId);
        if ((args.actionId === 'workflow.run.start' || workflowActionAddressesRepositoryV1(args.actionId, args.input))
          && isTrustedCallingSession
          && !(context.externalActionTarget?.kind === 'machine' && context.externalActionTarget.project)) {
          // Signed custody must already contain the exact workspace target.
          if (context.externalActionExecutionAuthorization) return actionStartTargetUnavailableV1(context,
            'workflow_owner', 'target_binding_mismatch');
          const target = await resolveCliActionCallerWorkflowTarget({ ...callerSessionResolution(context),
            // Bound Workflow ingress needs only the live workspace, not an
            // Account metadata read before Workflow availability is decided.
            readBoundSession: async () => ({
              metadata: params.getCurrentSessionMetadata ? params.getCurrentSessionMetadata() : readSessionLegacyMetadata(params),
              workDepth: undefined, backendTarget: undefined,
              machineId: await resolveCurrentSessionValue('machineId', context.signal),
              directory: await resolveCurrentSessionValue('path', context.signal) }),
            ...(context.externalActionTarget ? { target: context.externalActionTarget } : {}) });
          if (!target) return actionStartTargetUnavailableV1(context, 'workflow_owner', 'caller_workspace_unavailable');
          context = {
            ...context,
            externalActionTarget: target,
          };
        }
    return { ...args, context };
  };
  const workflowActionPort: NonNullable<ActionExecutorDeps['workflowAction']> = async (args) => {
      if (!workflowAction) {
        return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
      }
      const startedAtMs = Date.now();
      try {
        const resolved = await resolveWorkflowActionArgs(args);
        if ('ok' in resolved) return resolved;
        return await measureActionStartPhaseV1(resolved.context, 'workflow_owner', () => workflowAction(resolved));
      } catch (error) {
        const [{ normalizeWorkflowActionThrownError }, { logger }] = await Promise.all([import("./workflowActionExecutor"), import("@/ui/logger")]);
        return normalizeWorkflowActionThrownError(error, {
          operation: args.actionId, durationMs: Date.now() - startedAtMs,
          emit: diagnostic => logger.infoFile(JSON.stringify(diagnostic)),
        });
      }
    };

  const checkRetryApproval: NonNullable<NonNullable<ActionExecutorDeps['workflowAction']>['checkRetryApproval']> = async args => {
    if (params.workflowAction?.checkRetryApproval) return params.workflowAction.checkRetryApproval(args);
    if (params.workflowAction) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    if (!createOwnedWorkflowExecutor) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    try {
      const resolved = await resolveWorkflowActionArgs(args);
      if ('ok' in resolved) return resolved;
      const execute = await createOwnedWorkflowExecutor(resolved);
      return await execute.checkRetryApproval({ ...args, context: resolved.context });
    } catch (error) {
      const { normalizeWorkflowActionThrownError } = await import('./workflowActionExecutor');
      return normalizeWorkflowActionThrownError(error, undefined, true, args.actionId);
    }
  };
  const prepareRunUpdateApproval: NonNullable<NonNullable<ActionExecutorDeps['workflowAction']>['prepareRunUpdateApproval']> = async args => {
    if (params.workflowAction) {
      return params.workflowAction.prepareRunUpdateApproval?.(args)
        ?? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    }
    if (!createOwnedWorkflowExecutor) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    try {
      const resolved = await resolveWorkflowActionArgs(args);
      if ('ok' in resolved) return resolved;
      const execute = await createOwnedWorkflowExecutor(resolved);
      return await execute.prepareRunUpdateApproval({ ...args, context: resolved.context });
    } catch (error) {
      const { normalizeWorkflowActionThrownError } = await import('./workflowActionExecutor');
      return normalizeWorkflowActionThrownError(error, undefined, true, args.actionId);
    }
  };
  Object.assign(workflowActionPort, { checkRetryApproval, prepareRunUpdateApproval, prepareTriggerMutation: async (
    args: Parameters<NonNullable<NonNullable<ActionExecutorDeps['workflowAction']>['prepareTriggerMutation']>>[0],
  ) => {
    if (params.workflowAction) return params.workflowAction.prepareTriggerMutation?.(args) ?? null;
    if (!createOwnedWorkflowExecutor) return null;
    try {
      const execute = await createOwnedWorkflowExecutor(args);
      return await execute.prepareTriggerMutation(args);
    } catch (error) {
      const { normalizeWorkflowActionThrownError } = await import('./workflowActionExecutor');
      return normalizeWorkflowActionThrownError(error, undefined, true, args.actionId);
    }
  } });

  const prepareWorkflowRunStartApproval: CliWorkflowFamily['prepareWorkflowRunStartApproval'] = async (request, presentationDeps) => {
    if (request.actionId !== 'workflow.run.start' || !createOwnedWorkflowExecutor || params.workflowAction) return null;
    const startedAtMs = Date.now();
    const { invokeChild } = request;
    try {
      const args = { actionId: request.actionId, input: WorkflowRunStartRequestV1Schema.parse(request.input),
        context: request.context,
        ...(invokeChild ? { readReviewDocumentEdition: (...[subject, context]: Parameters<NonNullable<WorkflowActionExecuteArgs<'workflow.run.start'>['readReviewDocumentEdition']>>) => readReviewDocumentEditionV1(subject, context,
          (action, input) => invokeChild({ action, role: action, input })) } : {}),
      } satisfies WorkflowActionExecuteArgs<'workflow.run.start'>;
      const resolved = await resolveWorkflowActionArgs(args);
      if ('ok' in resolved) return resolved;
      const execute = await createOwnedWorkflowExecutor(resolved);
      return await execute.prepareStartApproval({ ...args, context: resolved.context }, presentationDeps);
    } catch (error) {
      const [{ normalizeWorkflowActionThrownError }, { logger }] = await Promise.all([import('./workflowActionExecutor'), import('@/ui/logger')]);
      return normalizeWorkflowActionThrownError(error, { operation: request.actionId,
        durationMs: Date.now() - startedAtMs, emit: diagnostic => logger.infoFile(JSON.stringify(diagnostic)) }, true);
    }
  };

  /** A step's start signature is for its Session alone. The check is the person's own Run, read with the sign-in they gave this Run. */
  const ownCheckContext = (context: ActionExecutorContext): ActionExecutorContext => {
    if (!params.credentials?.heldWorkflowRun) return context;
    const { externalActionExecutionAuthorization: _stepStart, externalActionTarget: _stepTarget, ...own } = context;
    return own;
  };
  const actionAutomationChecks: CliWorkflowFamily['actionAutomationChecks'] = workflowTriggers && actorAccountId
    ? { ...createWorkflowActorConsentPortV1({ actions: workflowTriggers, accountId: actorAccountId,
      resolveProject: async context => {
        const target = context.externalActionTarget;
        return target?.kind === 'session' ? (await resolveTriggerSession(target.sessionId, context)).project
          : context.actionCaller?.kind === 'session'
            ? (await resolveCliActionCallerWorkflowTarget(callerSessionResolution(context)))?.project
            : context.defaultSessionId
              ? (await resolveTriggerSession(context.defaultSessionId, context)).project
              : undefined;
      } }),
      wait: async ({ run, context }) => {
        const args = { run, context: ownCheckContext(context) };
        if (!createOwnedWorkflowExecutor) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        const owner = await createOwnedWorkflowExecutor({ actionId: 'workflow.run.wait', context: args.context }, undefined, args.context);
        if (!owner.waitAutomaticCheck) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        return owner.waitAutomaticCheck(args);
      },
      cancel: async ({ run, context }) => {
        const args = { run, context: ownCheckContext(context) };
        if (!createOwnedWorkflowExecutor) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        const owner = await createOwnedWorkflowExecutor({ actionId: 'workflow.run.cancel', context: args.context }, undefined, args.context);
        if (!owner.cancelAutomaticCheck) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
        await owner.cancelAutomaticCheck(args);
      },
    } : null;
  return { actionAutomationChecks, workflowTriggers, prepareSessionInitialAutomations, prepareNativeGoalOwner, resolveWorkflowMaterializer, readWorkflowApprovedOperation, readWorkflowActionReplayPolicy, readWorkflowActionStartContext, workflowAction, workflowActionPort, prepareWorkflowRunStartApproval,
    startCombinedWorkflow, waitForCombinedWorkflow, readCombinedWorkflowInvocations };
}
