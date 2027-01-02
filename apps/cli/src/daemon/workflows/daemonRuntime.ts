import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readConnectedWorkSuggestionActionId } from './sessionWorkSuggestion';
import { dispatchInstalledWorkflowSessionStart } from '@/api/installedWorkflowActionAuthorization';
import { createCliMachineActionTransport } from '@/session/actions/cliActionDeps/machineTransport';
import { createPrepareSessionSpawnTarget } from '@/session/creation/prepareSessionSpawnTarget';
import { createWorkflowRemoteSessionStartup } from './workflowRemoteSessionStartup';
import { readGithubPullRequestChangedFilesForAdmission, readGithubPullRequestForAdmission } from '@/scm/hostingProviders/readGithubPullRequestForAdmission';
import { prepareWorkflowDataCreationResultCapture, readSuiteDatabaseSetupRefusal } from '@/deployments/targets/workflowDataCreationResult';
import { prepareWorkflowDeploymentResultCapture } from '@/deployments/targets/workflowDeploymentResult';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { resolveDeploymentPreviewWorkflowSourceForHost } from '@/deployments/previewWorkflowSourceForHost';
import { readCurrentGithubPreviewSourceForHost } from '@/plugins/runtime/automations/readCurrentGithubPreviewSource';
import type {
  AccountApiTokensListActionOutputV1,
  ActionExecutorContext,
  WorkflowAcceptedSnapshotV1,
  WorkflowRunSummaryV1,
  WorkflowAcceptedAuthorizationV1,
} from '@happier-dev/protocol';
import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { resolveMcpToolDecisionV1 } from '@happier-dev/protocol/mcp/servers/tools/resolveMcpToolDecisionV1';
import {
  createRequesterAccountContextRetiredError,
  readRequesterAccountActionContext,
} from '../sessionEncryption/requesterAccountActionContext';
import { buildWorkflowActionContext, createWorkflowActionContextResolver } from './workflowActionContext';
import { stopsWorkflowOwnedWork } from './coordinator';
import type { WorkflowCoordinatorInvocation } from './coordinator';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1, LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { DaemonLocalServiceLauncherStartRequestV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { LocalServiceRunDatabaseStopInputV1Schema } from '@happier-dev/protocol/actions/specs/localServices';
import { createWorkflowActionRequestIdV1 } from '@happier-dev/protocol/workflows/workflowSessionScopeV1';
export { buildWorkflowActionContext } from './workflowActionContext';
import { readActionStartTargetUnavailableDetailsV1, type WorkflowConversationUnavailableDetailsV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { SessionInputCancelExactTurnResultV1Schema } from '@happier-dev/protocol/sessions/control/exactTurnCancellationV1';
import { createActionExecuteFailureError, projectActionFailureCauseV1, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1, readCompleteActionSpecV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionOperationListV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { admitAgentStartV1 } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectWorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { WorkflowRepositoryDefinitionGetResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { workflowLocatorRepairSearchRunIdV1 } from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import { readWorkflowRunLeafStartRequestV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { readActionCompletionRunObservationV1 } from '@happier-dev/protocol/actions/actionCompletion';
import type { ActionCompletionOperation, ActionCompletionRun } from '@happier-dev/protocol/actions/actionCompletion';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2, ActionOperationCancelV1ResponseSchema, ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { ExecutionRunGetResponseAnswerSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import {
  CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
  ConversationPermissionMediationSourceCurrentnessResultV1Schema,
} from '@happier-dev/channels-protocol/v1';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { captureServerHttpBaseUrl, resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { createWorkflowPullRequestPublisher, workflowRunFollowUpActionExecution } from './workflowPullRequestPublisher';
import { readInstallationIdentityIfExistsSync } from '../identity/store';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { resolveAutomationWorkerAccountEncryption } from '@/plugins/runtime/automations/automationAccountCurrentness';
import {
  acquireAuthoritativePluginRuntimeRegistryLease,
  readAuthoritativePluginSlotOccurrence,
  tryAcquireAuthoritativePluginRuntimeRegistryLease,
} from '@/plugins/runtime/reload/runtimeLease';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker, listRuntimeContributedActionDefinitions } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createActionSettingsProvider, createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { resolveProfiledActionsSettingsV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { resolveActionSurfaceAvailability } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import { parseActionSurfaceKey } from '@happier-dev/protocol/actions/executor/callerContext';
import { evaluateApiTokenGrantV1, isApiTokenGrantActionAllowedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { readApiTokenGrantDenialMessageV1 } from '@happier-dev/protocol/auth/apiTokenGrantDenialReasonV1';
import { readWorkflowTokenApprovalSurface } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { createWorkflowRequesterCustody } from './requesterCustody';
import { readRunFollowUpContentRefusal, type RunFollowUpContent } from './runFollowUpContent';
import { createCredentialedTargetActionCurrentIntent } from '@/session/actions/approvals/credentialedTargetActionCurrentIntent';
import { createCredentialedWorkflowMaterializationHostV1, createRunMachineCheck, createRestrictedWorkflowMaterializationHostV1, projectWorkflowConversationRoleSelection } from '@/session/actions/workflowMaterializationHost';
import type { sendSessionMessage } from '@/session/services/sendSessionMessage';
import type { cancelSessionInput } from '@/session/services/cancelSessionInput';
import { enqueueWorkflowSessionInput, observeWorkflowSessionInputResult } from './stepExecution';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { readManagedMachines } from '@/machines/managed/readManagedMachine';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readProjectAccountRows } from '@/workspaces/projectAccountRows';
import { ensureAcceptedManagedWorkspaceTarget } from '@/daemon/sessions/sessionTargetWorkspaces';
import type { StoredCredentials } from '@/persistence';
import { waitForDaemonAdmission, type DaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import { RequesterWorkAttributionV1Schema, type RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import { admitHeldWorkflowRunEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { sameAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { createWorkflowDiscussionResultPublisher } from './workflowDiscussionPublication';
import { createWorkflowStepReportPreparation, createWorkflowStepReportPublication } from './workflowStepReports';
import { createDiscussionReplyReturnPublisher } from '@/discussions/discussionReplyReturnPublisher';

import {
  createProductionWorkflowRunCoordinator,
  createWorkflowRunPushNotificationClient,
  resolveWorkflowTriggerClaimSource,
} from './production';
import {
  createWorkflowRunRecoveryReader,
} from './recovery';
import { createWorkflowInvocationRecoveryObserver, prepareWorkflowMessageDeliveryObservation, findCommittedWorkflowStartupSession, withEndedWorkflowRunUsage, resolveWorkflowSessionConversation } from './invocationRecoveryObserver';
import { resolveWorkflowAuthorizedSession } from './authorizedSession';
import { createWorkflowHomeOriginInput, createWorkflowRunStorageClient } from './workflowRunStorageClient';
import { observeForRunStart } from './missingAgentInstall';
import { createWorkflowRunCommittedNotificationHandler, createWorkflowRunReviewEntryNotificationHandler } from '@/notifications/activity/dispatchWorkflowRunUpdateNotification';
import { WorkflowSessionCompositionError } from './sessionStepExecutor';
import { ActionIdSchema, SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_TOOLS_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveTokenStartContext } from '@/session/actions/tokenStartContext';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '@happier-dev/protocol/actions/actionSpecs';
import { isDeploymentEnvironmentPlacementActionV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { resolveRequesterDeploymentMachine } from '@/deployments/resolveRequesterDeploymentMachine';
import { resolveExternalActionMachineTarget } from '@/daemon/externalActions/reconcileExternalActionTarget';
import { readTriageEntryComposerAttachmentRefV1 } from '@happier-dev/triage-protocol/v1';
import {
  isLentTriageAttachmentDestinationV1,
  prepareTriageAttachmentDispatchContextsOnRequesterV1,
} from '@/session/composer/prepareTriageAttachmentDispatchContextsOnRequesterV1';

type MachineAdmissionTransport = NonNullable<Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']>;


export async function cleanupTerminalRunLocalServices(input: Readonly<{
  actionExecutor: Pick<ReturnType<typeof createCliActionExecutorFromCredentials>, 'execute'>;
  machineId: string;
  requesterWorkAttributionV1?: RequesterWorkAttributionV1;
  run: WorkflowRunSummaryV1;
  accepted: WorkflowAcceptedSnapshotV1;
  readInvocations: () => Promise<readonly WorkflowCoordinatorInvocation[]>;
  signal?: AbortSignal;
}>): Promise<void> {
  const invocations = await input.readInvocations();
  const creatingInvocations = invocations.filter(invocation => {
    if (invocation.lifecycle !== 'completed' || invocation.execution?.kind !== 'action'
      || invocation.execution.actionId !== LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1) return false;
    const parsed = DaemonLocalServiceLauncherStartRequestV1Schema.safeParse(invocation.execution.input);
    return parsed.success && parsed.data.runDatabase !== undefined;
  });
  for (const creatingInvocation of creatingInvocations) {
    input.signal?.throwIfAborted();
    const removalFinished = invocations.some(invocation => {
      if (invocation.lifecycle !== 'completed' || invocation.execution?.kind !== 'action'
        || invocation.execution.actionId !== LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1) return false;
      const parsed = LocalServiceRunDatabaseStopInputV1Schema.safeParse(invocation.execution.input);
      return parsed.success && parsed.data.correlation.runId === input.run.id
        && parsed.data.correlation.invocationId === creatingInvocation.recordId;
    });
    if (removalFinished) continue;
    const actionContext = {
      ...buildWorkflowActionContext({
        ...input.accepted,
        runId: input.run.id,
        invocationRecordId: creatingInvocation.recordId,
        workspace: input.accepted.workspaceTarget.project,
        ...(input.signal ? { signal: input.signal } : {}),
      }, input.requesterWorkAttributionV1),
      actionRequestId: createWorkflowActionRequestIdV1({
        runId: input.run.id,
        logicalInvocationId: creatingInvocation.recordId,
        attempt: creatingInvocation.attempt,
      }),
      bypassApprovals: true as const,
    };
    try {
      const result = await input.actionExecutor.execute(LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1, {
        machineId: input.machineId,
        correlation: { runId: input.run.id, invocationId: creatingInvocation.recordId },
      }, actionContext);
      if (!result.ok) logger.warn('[workflowRecovery] Terminal Run local cleanup refused; recovery continues', { runId: input.run.id });
    } catch {
      logger.warn('[workflowRecovery] Terminal Run local cleanup failed; recovery continues', { runId: input.run.id });
    }
  }
}

/** Only the loaded origin input queue can prove that a committed step was withdrawn. */
export async function withdrawWorkflowOriginSessionInput(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  machineId: string;
  localInputId: string;
  signal?: AbortSignal;
}>): Promise<'withdrawn' | 'dispatched'> {
  const authorized = await resolveWorkflowAuthorizedSession(params);
  if (!authorized) throw new WorkflowSessionCompositionError('workflow_conversation_unavailable');
  const { target } = authorized;
  const request = {
    token: params.credentials.token, sessionId: params.sessionId,
    method: SESSION_RPC_METHODS.SESSION_WORKFLOW_STEP_WITHDRAW,
    request: { localInputId: params.localInputId },
    ...(params.signal ? { signal: params.signal } : {}),
  };
  let result: unknown;
  try {
    result = target.mode === 'plain'
      ? await callSessionRpc({ ...request, mode: 'plain' })
      : await callSessionRpc({ ...request, mode: 'e2ee', ctx: target.ctx });
  } catch {
    throw new WorkflowSessionCompositionError('workflow_origin_input_withdrawal_unavailable');
  }
  if (result !== 'withdrawn' && result !== 'dispatched') {
    throw new WorkflowSessionCompositionError('workflow_origin_input_withdrawal_unavailable');
  }
  return result;
}

/** After `dispatched`, request the canonical exact-turn stop, never Pending retirement. */
export async function cancelDispatchedWorkflowOriginSessionInput(params: Readonly<{
  credentials: StoredCredentials; sessionId: string; machineId: string; localInputId: string; signal?: AbortSignal;
}>): Promise<void> {
  const authorized = await resolveWorkflowAuthorizedSession(params);
  if (!authorized) throw new WorkflowSessionCompositionError('workflow_conversation_unavailable');
  const request = {
    token: params.credentials.token, sessionId: params.sessionId,
    method: SESSION_RPC_METHODS.SESSION_INPUT_CANCEL_EXACT_TURN_V1,
    request: { sessionId: params.sessionId, localId: params.localInputId },
    ...(params.signal ? { signal: params.signal } : {}),
  };
  try {
    const result = authorized.target.mode === 'plain'
      ? await callSessionRpc({ ...request, mode: 'plain' })
      : await callSessionRpc({ ...request, mode: 'e2ee', ctx: authorized.target.ctx });
    const parsed = SessionInputCancelExactTurnResultV1Schema.safeParse(result);
    if (!parsed.success || !parsed.data.ok || parsed.data.sessionId !== params.sessionId || parsed.data.localId !== params.localInputId) {
      throw new WorkflowSessionCompositionError('workflow_origin_input_stop_unavailable');
    }
  } catch {
    throw new WorkflowSessionCompositionError('workflow_origin_input_stop_unavailable');
  }
}

export { resolveWorkflowSessionConversation } from './invocationRecoveryObserver';

async function resolveAvailableEncryption(credentials: StoredCredentials, signal?: AbortSignal, home?: HomeReadConnection) {
  const { heldWorkflowRun } = credentials;
  const restricted = heldWorkflowRun && readRestrictedMachineCredentialScope(credentials.token);
  // This sign-in may ask Home only about its own Run.
  const resolved = restricted ? { kind: 'retry' as const, witness: WorkflowRunRecipientCensusResponseV1Schema.parse(
    await createWorkflowRunStorageClient({ token: credentials.token, machineId: restricted.machineId, homeReadConnection: home })
      .execute({ operation: 'run-key.census', runId: heldWorkflowRun.runId }, signal ? { signal } : {})).ownerAccountCurrentness,
  } : await resolveAutomationWorkerAccountEncryption({
    token: credentials.token,
    credentials,
    ...(signal ? { signal } : {}),
    readCurrentness: request => exchangeAfterHomeReconnect(home, request.signal, () => readAccountEncryptionCurrentnessForRead(request)),
  });
  const admitted = admitHeldWorkflowRunEncryptionV1(resolved, credentials.heldWorkflowRun);
  if (admitted.kind !== 'available') throw new Error('workflow_account_encryption_unavailable');
  return admitted;
}

export { createWorkflowInvocationRecoveryObserver } from './invocationRecoveryObserver';

export function createWorkflowAcceptedAuthorizationCurrentness(params: Readonly<{
  accountId: string;
  listAccountApiTokens: (
    signal?: AbortSignal,
    options?: Readonly<{ tokenId?: string }>,
  ) => Promise<AccountApiTokensListActionOutputV1>;
  resolveCurrentPluginOccurrenceId: (pluginId: string) => Promise<string | null>;
  isMediatedSourceCurrent: (
    sourceAuthority: NonNullable<WorkflowAcceptedAuthorizationV1['sourceAuthority']>,
    signal?: AbortSignal,
  ) => Promise<boolean>;
  now?: () => number;
}>) {
  const now = params.now ?? Date.now;
  return async ({ authorization, signal, onCredentialNotCurrent }: Readonly<{
    authorization: WorkflowAcceptedAuthorizationV1;
    signal?: AbortSignal;
    onCredentialNotCurrent?: () => void;
  }>): Promise<boolean> => {
    // A failed authority read is unknown, not revocation. The new Action's
    // admission owner handles it; only verified negatives return false.
    const principal = authorization.principal;
    if (authorization.sourceAuthority) {
      // The authoritative plugin-runtime lease proves the mediator's custody
      // at this new Action admission, not at each admitted Run leaf.
      const sourceMediatorOccurrenceId = await params.resolveCurrentPluginOccurrenceId(
        authorization.sourceAuthority.mediatorPluginId,
      );
      if (sourceMediatorOccurrenceId === null) return false;
      if (!(await params.isMediatedSourceCurrent(authorization.sourceAuthority, signal))) {
        return false;
      }
    }
    // Local principals are immutable acceptance attribution. Plugins are trusted
    // code, and the accepted Run outlives its originating Session or plugin load.
    if (principal.kind === 'host' || principal.kind === 'session' || principal.kind === 'plugin') {
      return true;
    }
    if (principal.accountId !== params.accountId || principal.principalId !== params.accountId) {
      return false;
    }
    const current = await params.listAccountApiTokens(signal, { tokenId: principal.credentialId });
    const token = current.tokens.find((candidate) => candidate.tokenId === principal.credentialId);
    const isCurrent = token !== undefined
      && (token.expiresAt === null || Date.parse(token.expiresAt) > now());
    if (!isCurrent) onCredentialNotCurrent?.();
    return isCurrent;
  };
}

/** Source-backed accepted-authority reader for new Action admission. */
export function createCredentialedWorkflowAcceptedAuthorizationCurrentness(params: Readonly<{
  credentials: StoredCredentials;
  accountId: string;
  serverId?: string;
  serverHttpBaseUrl?: string;
}>) {
  const serverId = params.serverId ?? configuration.activeServerId;
  const explicitBaseUrl = params.serverHttpBaseUrl;
  const readBaseUrl = explicitBaseUrl === undefined ? captureServerHttpBaseUrl() : () => explicitBaseUrl;
  return createWorkflowAcceptedAuthorizationCurrentness({
    accountId: params.accountId,
    listAccountApiTokens: async (signal, options) => {
      const list = createAccountServerActionDeps({ token: params.credentials.token, serverId,
        serverHttpBaseUrl: readBaseUrl() }).accountApiTokensListAction;
      if (!list) throw new Error('workflow_api_token_currentness_unavailable');
      const tokenId = options?.tokenId;
      let result = await list({
        input: tokenId ? { includeChildren: true, tokenId } : {},
        context: { surface: 'cli', authority: 'account_automation', serverId },
        ...(signal ? { signal } : {}),
      });
      if (tokenId && !('tokens' in result) && 'errorCode' in result && result.errorCode === 'invalid_request') {
        // Older servers reject the optional exact tokenId projection; fall back to the full Account list.
        result = await list({
          input: {},
          context: { surface: 'cli', authority: 'account_automation', serverId },
          ...(signal ? { signal } : {}),
        });
      }
      if (!('tokens' in result)) throw new Error('workflow_api_token_currentness_unavailable');
      return result;
    },
    resolveCurrentPluginOccurrenceId: async (pluginId) => (
      readAuthoritativePluginSlotOccurrence(pluginId)?.occurrenceId ?? null
    ),
    isMediatedSourceCurrent: async (sourceAuthority, signal) => {
      const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
      try {
        const result = await executeContributedAction({
          runtimeRegistry: lease.registry,
          actionId: buildQualifiedPluginContributionKey({
            pluginId: sourceAuthority.mediatorPluginId,
            localId: CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.permissionMediationSourceCurrentness,
          }),
          input: {
            sourceRef: sourceAuthority.sourceRef,
            sourceRevisionOrEpoch: sourceAuthority.sourceRevisionOrEpoch,
            remoteApprovalMaxScope: sourceAuthority.remoteApprovalMaxScope,
          },
          context: {
            surface: 'plugin',
            invocationSurface: 'background',
            ...(signal ? { signal } : {}),
          },
        });
        if (!result.matched || !result.result.ok) throw new Error('workflow_source_currentness_unavailable');
        const parsed = ConversationPermissionMediationSourceCurrentnessResultV1Schema.safeParse(
          result.result.result,
        );
        if (!parsed.success) throw new Error('workflow_source_currentness_unavailable');
        return parsed.data.current;
      } finally {
        await lease.release();
      }
    },
  });
}

const actionRunMethods = {
  'execution.run.get': SESSION_RPC_METHODS.EXECUTION_RUN_GET,
  'execution.run.stop': SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
  'execution.run.wait': SESSION_RPC_METHODS.EXECUTION_RUN_WAIT,
} as const;

/** A helper started in a Session is known to that Session's host; any other Run to this computer. */
export async function requestActionRun(
  executor: Pick<ReturnType<typeof createCliActionExecutorFromCredentials>, 'execute'>,
  computer: Readonly<{ machineId: string; machineActionDirectTargetTransport: import('@/session/actions/createCliActionDeps').MachineActionDirectTargetTransport }>,
  actionId: keyof typeof actionRunMethods,
  request: Readonly<{ runId: string; includeStructured?: true; condition?: 'terminal'; waitForOutput?: ActionCompletionRun['observation'] }>,
  signal?: AbortSignal,
  sessionId?: string,
): Promise<unknown> {
  if (!sessionId) return await computer.machineActionDirectTargetTransport.invoke(
    actionRunMethods[actionId], request, signal ? { signal } : undefined);
  // This is background account automation observing a Run it started in that Session.
  const result = await executor.execute(actionId, { sessionId, ...request }, {
    surface: 'cli', authority: 'account_automation', executionRunTargetMachineId: computer.machineId,
    ...(signal ? { signal } : {}),
  });
  return result.ok ? result.result : result;
}

/** Production composition; the Automation worker remains the claim owner. */
export function createProductionDaemonWorkflowRuntime(params: Readonly<{
  admitWorkflowCheckout?: import('@/session/actions/cliActionDeps/types').CliActionDepsParams['admitRequesterArtifactCheckout'];
  readTryItView?: import('./reviewTryItReport').ReadReviewTryItViewFacts;
  admissionDrain?: DaemonAdmissionDrain;
  secretSources?: import('@/plugins/runtime/lifecycle/contributions/targetSecretSources').TargetSecretSourcesV1;
  credentials: StoredCredentials;
  accountId: string;
  machineOwnerAccountId?: string;
  installedTransportToken?: string;
  serverId?: string;
  /** Built from this Machine's own sign-in, not a claimed requester's. Absent counts as a requester's runtime. */
  machineOwnRuntime?: boolean;
}>) {
  const serverId = params.serverId ?? configuration.activeServerId;
  const readBaseUrl = captureServerHttpBaseUrl();
  const admissionDrain = params.admissionDrain;
  const matchesCurrentHome = async (candidateHomeId: string, serverIdentityId?: string, allowProfileId?: boolean): Promise<boolean> => {
    if (serverIdentityId) return candidateHomeId === serverIdentityId || (allowProfileId === true && candidateHomeId === serverId);
    return await isServerProfileHomeIdentity(serverId, candidateHomeId);
  };
  const readWorkflowRequesterStamp = (input: Readonly<{
    machineId: string;
    serverIdentityId?: string;
    requesterWorkAttributionV1?: RequesterWorkAttributionV1;
  }>) => {
    const parsed = RequesterWorkAttributionV1Schema.safeParse(input.requesterWorkAttributionV1);
    if (!parsed.success) return undefined;
    const stamp = parsed.data;
    return (stamp.serverId === serverId || stamp.serverId === input.serverIdentityId)
      && stamp.accountId === params.accountId && stamp.machineId === input.machineId ? Object.freeze(stamp) : undefined;
  };
  const operationRpc = async (transport: import('@/session/actions/createCliActionDeps').MachineActionDirectTargetTransport,
    operation: ActionCompletionOperation, kind: 'get' | 'cancel' | 'wait', signal?: AbortSignal,
    includeSetupReview?: true, serverIdentityId?: string) => {
    if (!await matchesCurrentHome(operation.serverId, serverIdentityId, true)) throw new Error('action_operation_home_mismatch');
    const method = kind === 'cancel' ? ACTION_OPERATION_RPC_METHODS_V1.cancel : ACTION_OPERATION_RPC_METHODS_V2.get;
    const request = { operationId: operation.operationId, ...(kind === 'wait' ? { waitForTerminal: true,
      ...(includeSetupReview ? { includeSetupReview } : {}) } : {}) };
    // The installed daemon already owns this operation. Observe its exact
    // custody locally, as discovery does, without another Home RPC admission.
    // A retained operation on a different Machine still uses its original route.
    if (operation.machineId === transport.machineId) return await transport.invoke(method, request,
      signal ? { signal } : undefined);
    return await callExactMachineRpc({ credentials: params.credentials, machineId: operation.machineId,
      serverUrl: resolveServerHttpBaseUrl(), authorityCeiling: 'account_automation',
      method, request,
      ...(kind === 'wait' ? { timeoutMs: null } : {}), ...(signal ? { signal } : {}),
    });
  };
  const isAcceptedAuthorizationCurrent = createCredentialedWorkflowAcceptedAuthorizationCurrentness(params);
  /** A Run's notices go to the person it belongs to, by their settings; never by those of the computer's Account instead. */
  const runNotices = (requester: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1 | null | undefined) => ({
    secretSources: params.secretSources,
    expoPushSender: createWorkflowRunPushNotificationClient(params.credentials),
    ...(params.machineOwnRuntime ? {} : { operationContext: requester ?? null }),
  });
  // This computer can't open the person's Settings, so what they chose for these Actions came with their saved start.
  const savedLaunchFacts = params.credentials.heldWorkflowRun?.birth.launchFacts ?? params.credentials.pressedWorkflowRun?.launchFacts;
  const armedActionChoices = savedLaunchFacts?.actionChoices;
  const armedActionSettings = armedActionChoices ? { actionsSettingsProvider: { getActionsSettings: () => armedActionChoices } } : {};
  return {
    isAcceptedAuthorizationCurrent,
    createCoordinatorForMachine(input: Readonly<{
      machineId: string;
      homeReadConnection?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['homeReadConnection'];
      /** The Home delegated this Account's first start to the computer it made; its sign-in can't read the Home's record. */
      homeMadeOwnComputer?: true;
      /** What this claim's own token start was admitted with. The claim's owner disposes it after the follow-ups. */
      followUpContent?: RunFollowUpContent;
      copyScheduledProjectFiles?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['copyScheduledProjectFiles'];
      onCommittedTransition?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['onCommittedTransition'];
      sessionStartup?: import('./sessionStepExecutor').WorkflowSessionStartup;
      postWorkflowMessage?: import('./production').WorkflowProductionExecutionDeps['postWorkflowMessage'];
      readInputContinuation?: import('./production').WorkflowProductionExecutionDeps['readInputContinuation'];
      cancelWorkflowSessionInput?: typeof cancelSessionInput;
      requesterWorkAttributionV1?: RequesterWorkAttributionV1;
      savedSecretOperationContext?: Parameters<typeof createCredentialedWorkflowMaterializationHostV1>[0]['savedSecretOperationContext'];
      machineAdmissionTransport: MachineAdmissionTransport;
      machineActionDirectTargetTransport: import('@/session/actions/createCliActionDeps').MachineActionDirectTargetTransport;
      runActionOperation?: import('@happier-dev/protocol').ActionExecutorDeps['runActionOperation'];
      resolveActionRequesterContext?: ReturnType<typeof import('./workflowMachineTransport').createWorkflowRunMachineTransport>['resolveActionRequesterContext'];
      cloneEnrolledRepository?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['cloneEnrolledRepository'];
      invokeProjectFilesSource?: ReturnType<typeof import('./workflowMachineTransport').createWorkflowRunMachineTransport>['invokeProjectFilesSource'];
      enrolledRunAdmission?: import('./heldWorkflowAction').EnrolledRunAdmission;
      managedMachineAction?: import('@happier-dev/protocol').ActionExecutorDeps['managedMachineAction'];
      openManagedProjectWorkspace?: Parameters<typeof ensureAcceptedManagedWorkspaceTarget>[0]['openTarget'];
      openRunSandbox?: (request: import('./openRunSandbox').RunSandboxRequest) =>
        ReturnType<NonNullable<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['openRunSandbox']>>;
      resolveRequesterFolder?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveRequesterFolder'];
      sessionActionRpcTransport?: import('@/session/actions/createCliActionDeps').SessionActionRpcTransport;
      browserRuntimeActionExecute?: Parameters<typeof createCliActionExecutorFromCredentials>[0]['browserRuntimeActionExecute'];
      readBrowserCredentialTarget?: import('./production').WorkflowProductionExecutionDeps['readBrowserCredentialTarget'];
      installationIdentity?: Readonly<{ installationId: string; privateKey: import('@/api/externalActionExecutionAuthorization').ExternalActionMachineRequestSigningKey }>;
      serverIdentityId?: string;
    }>) {
      const requesterWorkAttributionV1 = readWorkflowRequesterStamp(input);
      const savedSecretOperationContext = input.savedSecretOperationContext;
      const pressed = input.enrolledRunAdmission?.pressed;
      const runsAsInstalledAccount = params.machineOwnRuntime && !pressed && !input.homeMadeOwnComputer;
      const prepareAttachments: Parameters<typeof enqueueWorkflowSessionInput>[0]['prepareAttachments'] = !runsAsInstalledAccount
        ? undefined
        : async ({ attachments, sessionId, localId, targetMachineId, signal }) => {
          // A reused Session can live on another computer than the Workflow.
          if (!targetMachineId || targetMachineId === input.machineId || !attachments.some(attachment =>
            attachment.presentation.dispatchContext === undefined && readTriageEntryComposerAttachmentRefV1(attachment, params.accountId))) {
            return attachments;
          }
          return await runWithServerHttpBaseUrl(readBaseUrl(), async () => {
            const requesterSide = await isLentTriageAttachmentDestinationV1({
              credentials: params.credentials, machineId: targetMachineId, requesterAccountId: params.accountId,
              ...(signal ? { signal } : {}),
            });
            if (!requesterSide) return attachments;
            const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
            try {
              return await prepareTriageAttachmentDispatchContextsOnRequesterV1({
                drafts: attachments, registry: lease?.registry.composerAttachments ?? null,
                requesterSide, requesterAccountId: params.accountId, sessionId, localId,
                ...(signal ? { signal } : {}),
              });
            } finally {
              await lease?.release().catch(() => logger.warnLocalFile('[WORKFLOW] Could not release the attachment runtime lease'));
            }
          });
        };
      const resolveRunEncryption = async (signal?: AbortSignal) => {
        if (!pressed) return await resolveAvailableEncryption(params.credentials, signal, input.homeReadConnection);
        const witness = pressed.accountCurrentness;
        if (witness.mode === 'plain' && witness.contentKeyFingerprint === null) {
          return { kind: 'available' as const, witness: { ...witness, mode: 'plain' as const, contentKeyFingerprint: null } };
        }
        const held = admitHeldWorkflowRunEncryptionV1({ kind: 'retry' as const, witness }, params.credentials.heldWorkflowRun);
        if (held.kind !== 'available') throw new Error('workflow_account_encryption_unavailable');
        return held;
      };
      const pressedRunStorage = pressed && createWorkflowRunStorageClient({
        token: params.credentials.token, machineId: input.machineId, pressedRunId: pressed.runId,
      });
      const fallbackActionSettingsProvider = savedSecretOperationContext || pressed
        ? null
        : createActionSettingsProvider({ scopeKey: resolveAccountSettingsScopeKey(params.credentials) });
      const actionExecutor = createCliActionExecutorFromCredentials({
        credentials: params.credentials,
        serverId,
        serverApiUrl: resolveServerHttpBaseUrl(),
        machineId: input.machineId,
        workflowHomeReadConnection: input.homeReadConnection,
        browserRuntimeActionExecute: input.browserRuntimeActionExecute,
        ...(savedSecretOperationContext ? {
          savedSecretOperationContext,
          accountPluginActions: true,
          actionsSettingsProvider: createSnapshotActionSettingsProvider(() => {
            const snapshot = savedSecretOperationContext.readSnapshot();
            if (!snapshot) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
            return snapshot;
          }, savedSecretOperationContext),
        } : {}),
        ...(pressed && pressedRunStorage ? {
          actionsSettingsProvider: { getActionsSettings: () => ({ v: 1 as const, actions: {} }) },
          pressedWorkflowRunReadCustody: {
            runId: pressed.runId, accountId: params.accountId, storage: pressedRunStorage, resolveEncryption: resolveRunEncryption,
          },
        } : {}),
        ...armedActionSettings,
        ...(requesterWorkAttributionV1 ? { workflowRequesterCustody: createWorkflowRequesterCustody({
          credentials: params.credentials, attribution: requesterWorkAttributionV1,
          happyHomeDir: configuration.happyHomeDir, serverHttpBaseUrl: readBaseUrl(),
          homeServerIdentityId: input.serverIdentityId, machineAdmission: savedSecretOperationContext?.machineAdmission,
        }) } : {}),
        machineAdmissionTransport: input.machineAdmissionTransport,
        machineActionDirectTargetTransport: input.machineActionDirectTargetTransport,
        ...(input.runActionOperation ? { runActionOperation: input.runActionOperation } : {}),
        ...(input.sessionActionRpcTransport ? { sessionActionRpcTransport: input.sessionActionRpcTransport } : {}),
        ...(input.installationIdentity ? { externalActionMachineInstallationId: input.installationIdentity.installationId,
          externalActionMachineRequestPrivateKey: input.installationIdentity.privateKey } : {}),
        ...(input.serverIdentityId ? { serverIdentityId: input.serverIdentityId } : {}),
        ...(input.managedMachineAction ? { managedMachineAction: input.managedMachineAction } : {}),
        workflowAcceptedAuthorizationCurrentness: isAcceptedAuthorizationCurrent,
        pluginActionExecutionOwner: 'current_process',
        listContributedActionDefinitions: createCommittedContributedActionDefinitionLister(),
        invokeContributedAction: createCommittedContributedActionInvoker({
          daemonHoldsApprovalWaiter: true,
          requestCurrentIntent: createCredentialedTargetActionCurrentIntent(params.credentials),
        }),
      });
      const readHostActionContract: NonNullable<Parameters<typeof createCredentialedWorkflowMaterializationHostV1>[0]["readHostActionContract"]> = async (actionId, target) => {
        if (target.machineId !== input.machineId) return null;
        const contributed = parseQualifiedPluginActionId(actionId);
        const spec = await readCompleteActionSpecV1({ actionId, ...(target.signal ? { signal: target.signal } : {}),
          read: async input => {
            const result = await actionExecutor.execute('action.spec.get', input, {
              surface: contributed ? 'agent' : 'cli', authority: 'account_automation',
              workflowActionContractRead: true,
              externalActionTarget: { kind: 'machine', machineId: target.machineId, project: { machineId: target.machineId, directory: target.directory } },
              ...(target.signal ? { signal: target.signal } : {}),
            });
            if (!result.ok) throw createActionExecuteFailureError(result);
            return result.result;
          },
        });
        if (contributed && spec.automation?.workflowStep !== true) return null;
        return freezeWorkflowActionContractV1(contributed ? { ...spec, outputSchema: spec.outputSchema ?? {} } : spec);
      };
      const remoteStartupHost = input.installationIdentity && input.serverIdentityId
        ? { ...input.installationIdentity, serverIdentityId: input.serverIdentityId } : undefined;
      const machineTransport = createCliMachineActionTransport({
        credentials: params.credentials, serverId, serverIdentityId: input.serverIdentityId,
        serverHttpBaseUrl: readBaseUrl(), machineActionDirectTargetTransport: input.machineActionDirectTargetTransport,
      });
      const prepareFreshSessionTarget = createPrepareSessionSpawnTarget({ credentials: params.credentials }, machineTransport.callMachineAction);
      const remoteSessionStartup = remoteStartupHost && createWorkflowRemoteSessionStartup({
        accountId: params.accountId,
        dispatch: async request => await dispatchInstalledWorkflowSessionStart({
          ...remoteStartupHost, credentials: params.credentials, serverId, serverHttpBaseUrl: readBaseUrl(),
          machineId: input.machineId, target: { kind: 'machine', machineId: request.input.executionTarget.machineId },
          input: request.input, context: request.context, sessionStartLeaf: { invocationId: request.invocationId },
        }),
        observe: async (operation, mode, signal) => ActionOperationGetV1ResponseSchema.parse(await operationRpc(
          input.machineActionDirectTargetTransport, operation, mode === 'get' ? 'get' : 'wait',
          signal, mode === 'review' ? true : undefined, input.serverIdentityId)),
        cancel: async operation => await operationRpc(
          input.machineActionDirectTargetTransport, operation, 'cancel', undefined, undefined, input.serverIdentityId),
        observeApproval: async ({ artifactId, machineId, requestId, signal }) => await actionExecutor.observeRecordedApprovalExecution({
          artifactId, signal: signal ?? new AbortController().signal,
          shouldWithdrawOnAbort: () => stopsWorkflowOwnedWork(signal),
          expectedOrigin: { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId, accountId: params.accountId,
            serverIdentityId: remoteStartupHost.serverIdentityId, machineId },
        }),
        discover: async ({ machineId, runId, creationKey, signal }) => await findCommittedWorkflowStartupSession({
          credentials: params.credentials, serverId, serverIdentityId: remoteStartupHost.serverIdentityId,
          machineId, runId, creationKey, homeReadConnection: input.homeReadConnection, ...(signal ? { signal } : {}),
        }),
      });
      const resolveMaterializer = createCredentialedWorkflowMaterializationHostV1({
        credentials: params.credentials, accountId: params.accountId,
        ...(input.savedSecretOperationContext ? { savedSecretOperationContext: input.savedSecretOperationContext } : {}),
        serverId, serverIdentityId: input.serverIdentityId,
        heldRunMachineTransport: input.machineActionDirectTargetTransport,
        // The Run's own transport carries the admission Home gave its requester with the claim.
        callMachineAction: createRunMachineCheck(input.machineActionDirectTargetTransport, async (request) =>
          await callExactMachineRpc({ credentials: params.credentials, machineId: request.machineId,
            serverUrl: resolveServerHttpBaseUrl(), authorityCeiling: 'account_automation',
            method: request.method, request: request.request, reattachOnReconnect: true,
            ...(request.signal ? { signal: request.signal } : {}) })),
        readWorkflowDefinition: async (ref, signal) => {
          const encryption = await resolveRunEncryption(signal);
          const source = await resolveWorkflowTriggerClaimSource({ target: { kind: 'workflow', ref: formatWorkflowDefinitionRefV1(ref) },
            credentials: params.credentials, encryption, ...(signal ? { signal } : {}) });
          return source ? { ...source, sourceKey: formatWorkflowDefinitionRefV1(ref) } : null;
        },
        readHostActionContract,
      });
      const resolveRestrictedMaterializer = createRestrictedWorkflowMaterializationHostV1({
        credentials: params.credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl(), serverId, serverIdentityId: input.serverIdentityId,
        machineTransport: input.machineActionDirectTargetTransport,
        readHostActionContract: async (actionId, target) => {
          const builtin = ActionIdSchema.safeParse(actionId);
          if (builtin.success) return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(builtin.data)));
          return actionId === await readConnectedWorkSuggestionActionId() ? readHostActionContract(actionId, target) : null;
        },
      });
      const resolveMaterializationHost: NonNullable<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveMaterializationHost']> = async (claim) => {
        const { originSessionId, placementOrigin } = claim;
        const target = { machineId: input.machineId, directory: claim.directory, signal: claim.signal };
        // A computer made for this Run could not ask which plugins the person uses before it held the Run.
        await pluginReloadController.recoverFailedAccountCensus(claim.signal);
        const observe = async () => claim.restrictedLaunchFacts
          ? { ...await resolveRestrictedMaterializer(target), agentStartPolicySnapshot: claim.restrictedLaunchFacts }
          : await resolveMaterializer({ ...target, roleSelection: originSessionId || placementOrigin ? async () => {
            const origin = placementOrigin ?? await resolveWorkflowSessionConversation({
              credentials: params.credentials, sessionId: originSessionId!, homeReadConnection: input.homeReadConnection,
              ...(claim.signal ? { signal: claim.signal } : {}),
            });
            if (!origin) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
            return projectWorkflowConversationRoleSelection(origin, input.machineId);
          } : undefined });
        const materialization = await observeForRunStart({ observe, machineId: input.machineId,
          transport: input.machineActionDirectTargetTransport, admitted: true,
          // The Account's own sealed start runs with that start's credentials, on the computer the Home made for it.
          owner: async () => input.homeMadeOwnComputer ? 'home_delegated'
            : params.machineOwnRuntime && input.serverIdentityId ? { credentials: params.credentials,
              serverHttpBaseUrl: resolveServerHttpBaseUrl(), homeId: input.serverIdentityId, accountId: params.accountId } : null,
          ...(claim.signal ? { signal: claim.signal } : {}) });
        const current = materialization.agentStartPolicySnapshot;
        return { ...materialization, admitLeaf: async (leaf, facts) => admitAgentStartV1(current.policy,
          readWorkflowRunLeafStartRequestV1(leaf), {
            caller: { kind: 'originless', runId: claim.runId, runDepth: claim.workDepth,
              ...(claim.originSessionId ? { runOriginSessionId: claim.originSessionId } : {}) },
            baseline: { machineId: input.machineId, directory: claim.directory }, ledSubtreeSessionIds: [],
            roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
            callerPermissionCeiling: facts.permissionCeiling, workDepthLimit: current.workDepthLimit,
            allowLists: current.allowLists,
            ...(claim.machineDriveReach ? { machineDriveReach: claim.machineDriveReach } : {}),
            ...(claim.machineDriveReachCallerMachineId ? { machineDriveReachCallerMachineId: claim.machineDriveReachCallerMachineId } : {}),
          }) };
      };
      const resolveActionPolicyMaterializer: typeof resolveMaterializer = pressed && !params.credentials.heldWorkflowRun
        ? async target => ({ ...await resolveRestrictedMaterializer(target),
          agentStartPolicySnapshot: savedLaunchFacts ?? projectWorkflowMaterializationLaunchFacts(accountSettingsParse({})) })
        : resolveMaterializer;
      const runStartMaterial = params.credentials.heldWorkflowRun ?? (pressed && params.credentials.pressedWorkflowRun
        ? { runId: pressed.runId, birth: params.credentials.pressedWorkflowRun } : undefined);
      const resolveWorkflowActionContext = createWorkflowActionContextResolver(resolveActionPolicyMaterializer, requesterWorkAttributionV1,
        input.resolveActionRequesterContext, input.installationIdentity && input.serverIdentityId
          ? { ...input.installationIdentity, serverId, serverIdentityId: input.serverIdentityId,
            serverHttpBaseUrl: resolveServerHttpBaseUrl() }
          : undefined, runStartMaterial);
      const resolveConversation = async ({ sessionId, machineId, signal, onUnavailable }: Readonly<{
        sessionId: string;
        machineId: string;
        signal?: AbortSignal;
        onUnavailable?: (details: WorkflowConversationUnavailableDetailsV1) => void;
      }>) => {
        return await resolveWorkflowSessionConversation({
          credentials: params.credentials,
          sessionId, machineId, homeReadConnection: input.homeReadConnection,
          ...(signal ? { signal } : {}),
          ...(onUnavailable ? { onUnavailable } : {}),
        });
      };
      const openTarget = input.openManagedProjectWorkspace;
      const startHost = { machineId: input.machineId, installation: input.installationIdentity, homeReadConnection: input.homeReadConnection,
        credentials: params.credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl() };
      const notices = runNotices(savedSecretOperationContext);
      const notifyCommittedTransition = createWorkflowRunCommittedNotificationHandler({
        ...notices,
        followSource: { token: params.credentials.token, serverHttpBaseUrl: resolveServerHttpBaseUrl() },
      });
      const buildActionContext = async (execution: Parameters<typeof resolveWorkflowActionContext>[0]) => {
        const context = await resolveWorkflowActionContext(execution);
        const policy = pressed ? execution.origin?.actionPolicy : undefined;
        return {
          ...context,
          ...(policy?.actionsSettings ? { actionsSettings: policy.actionsSettings } : {}),
          ...(pressed && context.approvalProfileId ? { approvalProfile: bindApprovalProfileV1(
            (policy?.pressedWorkflowApprovalProfiles ?? params.credentials.heldWorkflowRun?.birth.approvalProfiles
              ?? params.credentials.pressedWorkflowRun?.approvalProfiles ?? [])
              .map(profile => ({ id: profile.id, profile })), context.approvalProfileId,
          ) } : {}),
          workflowActionMachineTransport: input.machineActionDirectTargetTransport,
        };
      };
      const startLocatorRepair = async ({ run, locatorRepair }: Parameters<NonNullable<
        Parameters<typeof createProductionWorkflowRunCoordinator>[0]['onCommittedTransition']
      >>[0]) => {
        if (!locatorRepair) return;
        let opened: Awaited<ReturnType<RunFollowUpContent['open']>> | undefined;
        try {
          const occurrences = await locatorRepair.readOccurrences();
          if (occurrences.length === 0) return;
          const context = await buildActionContext(workflowRunFollowUpActionExecution({ run, ...locatorRepair }));
          opened = await input.followUpContent?.open(run.id, context.externalActionExecutionAuthorization, locatorRepair.signal);
          const result = await actionExecutor.execute(WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, { runId: run.id, occurrences }, {
            ...context, ...(opened ? { externalActionExecutionAuthorization: opened.authorization } : {}),
            actionRequestId: workflowLocatorRepairSearchRunIdV1(run.id), refuseOnApprovalRequired: true,
          });
          if (!result.ok) throw createActionExecuteFailureError(result);
        } catch (error) {
          const failure = parseActionExecuteFailure(error);
          const cause = projectActionFailureCauseV1(error);
          const availability = readActionStartTargetUnavailableDetailsV1(failure?.details);
          const reason = ('diagnostic' in cause ? cause.diagnostic?.reason : undefined) ?? availability?.reason;
          logger.warnLocalFile('[WORKFLOW] Automatic locator repair unavailable', {
            runId: run.id, code: failure?.errorCode ?? cause.errorCode, reason,
          });
        } finally { opened?.dispose(); }
      };
      const preparePullRequestPublication = createWorkflowPullRequestPublisher({
        webappUrl: configuration.webappUrl, serverId, prepare: actionExecutor.prepare, restricted: pressed !== undefined,
        note: (runId, code) => logger.warnLocalFile('[WORKFLOW] Pull request publication failed', { runId, code }),
        buildContext: publication => buildActionContext(workflowRunFollowUpActionExecution(publication)),
      });
      return createProductionWorkflowRunCoordinator({
        token: params.credentials.token,
        homeReadConnection: input.homeReadConnection,
        ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
        accountId: params.accountId,
        machineId: input.machineId,
        machineOwnRuntime: params.machineOwnRuntime,
        canReportWorkflowOnStop: params.accountId === params.machineOwnerAccountId,
        ...(params.installedTransportToken && params.accountId !== params.machineOwnerAccountId && input.installationIdentity ? {
          scopedReportHome: { token: params.installedTransportToken, serverId, serverHttpBaseUrl: readBaseUrl(),
            installationId: input.installationIdentity.installationId },
        } : {}),
        preparePullRequestPublication,
        readLocatorRepairSearchRefusal: accepted => readRunFollowUpContentRefusal(accepted, input.followUpContent),
        onCommittedTransition: async transition => {
          if (!transition.publicationRecovery) {
            try {
              await input.onCommittedTransition?.(transition);
            } finally {
              await notifyCommittedTransition(transition);
            }
          }
          const publication = transition.publishPullRequest?.().catch(() => {
            logger.warnLocalFile('[WORKFLOW] Pull request publication failed', {
              runId: transition.run.id, code: 'pull_request_publication_unavailable',
            });
          });
          if (!transition.locatorRepair) return publication ? { followUps: publication } : undefined;
          return {
            followUps: publication ? publication.then(() => startLocatorRepair(transition)) : startLocatorRepair(transition),
          };
        },
        onReviewEntered: createWorkflowRunReviewEntryNotificationHandler(notices),
        resolveAccountEncryption: resolveRunEncryption,
        ...(pressedRunStorage ? { storage: pressedRunStorage } : {}),
        isAcceptedAuthorizationCurrent,
        ...(admissionDrain ? { admissionDrain, waitForNewWorkAdmission: (signal?: AbortSignal) =>
          waitForDaemonAdmission(admissionDrain, signal) } : {}),
        resolveControllerContext: async ({ runId, accepted, automation, signal }) => {
          const context = await resolveWorkflowActionContext({
            runId, source: accepted.source, authorization: accepted.authorization, workspace: accepted.workspaceTarget.project,
            ...(automation ? { sourceKey: '$root', automationId: automation.id, automationCause: automation.cause } : {}),
            workDepth: accepted.workDepth,
            ...(accepted.origin ? { origin: accepted.origin } : {}),
            ...(accepted.origin?.originSessionId ? { originSessionId: accepted.origin.originSessionId } : {}),
            ...(signal ? { signal } : {}),
          });
          const requesterSettings = savedSecretOperationContext?.readSnapshot();
          const preference = savedSecretOperationContext
            ? requesterSettings?.source === 'none' ? undefined : requesterSettings?.settings.paidAutomaticWorkV1
            : fallbackActionSettingsProvider?.getAccountSettings()?.paidAutomaticWorkV1;
          return { ...context, paidAutomaticWorkV1: preference ?? { mode: 'manual' } };
        },
        resolveMaterializationHost,
        ...(input.resolveRequesterFolder ? { resolveRequesterFolder: input.resolveRequesterFolder } : {}),
        ...(input.openRunSandbox ? { openRunSandbox: (request: import('./production').OpenWorkflowRunSandboxRequest) =>
          input.openRunSandbox!({ ...request, requesterAccountId: params.accountId, requesterCredentials: params.credentials,
            ...(requesterWorkAttributionV1 ? { requesterAttribution: requesterWorkAttributionV1 } : {}),
            ...(input.invokeProjectFilesSource ? {
              invokeProjectFilesSource: input.invokeProjectFilesSource,
            } : {}),
            ...(savedSecretOperationContext ? { requesterOperationContext: savedSecretOperationContext } : {}),
          }) } : {}),
        ...(input.copyScheduledProjectFiles ? { copyScheduledProjectFiles: input.copyScheduledProjectFiles } : {}),
        ...(input.cloneEnrolledRepository ? { cloneEnrolledRepository: input.cloneEnrolledRepository } : {}),
        ...(input.invokeProjectFilesSource ? { openTriggeredRepository: input.invokeProjectFilesSource } : {}),
        ...(runsAsInstalledAccount ? { readGithubPullRequestForAdmission, readGithubPullRequestChangedFilesForAdmission } : {}),
        mayStrangersWriteEvent: async ({ pluginId, localId }) => {
          const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
          try {
            const event = lease.registry.contributes.events?.find(entry => entry.pluginId === pluginId && entry.definition.localId === localId)?.definition;
            return event?.kind !== 'event' || event.automation?.source.strangersCanWrite === true;
          } finally { await lease.release(); }
        },
        ...(openTarget ? { restoreManagedWorkspaceSource: (workspace, signal) =>
          ensureAcceptedManagedWorkspaceTarget({ workspace, requesterAccountId: params.accountId, openTarget, signal }) } : {}),
        resolveDeploymentPreviewWorkflow: async ({ templateRef, expectedOwner, event, sourceEnrollment, expectedHeadSha, runId, signal }) => {
          const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
          try {
            const serverHttpBaseUrl = resolveServerHttpBaseUrl();
            return await resolveDeploymentPreviewWorkflowSourceForHost({ templateRef, event, sourceEnrollment, occurrenceKey: runId,
              ...(expectedHeadSha === undefined ? {} : { expectedHeadSha }), ...(expectedOwner ? { expectedOwner } : {}),
              executor: actionExecutor, credentials: params.credentials, serverHttpBaseUrl,
              readCurrentPullRequest: async request => (await readCurrentGithubPreviewSourceForHost({
                credentials: params.credentials, serverHttpBaseUrl, templateRef: request.templateRef,
                enrollment: request.sourceEnrollment, pullRequest: { id: request.event.id, number: request.event.number }, signal,
              })).current,
              contributes: lease.registry.contributes, ...(signal ? { signal } : {}) });
          } finally { await lease.release(); }
        },
        readRepositoryWorkflow: async ({ workflow, commit, project, signal }) => {
          const result = await actionExecutor.execute(WORKFLOW_DEFINITION_GET_ACTION_ID_V1, { workflow, ...(commit === undefined ? {} : { commit }) }, {
            surface: 'cli', authority: 'account_automation', serverId, serverIdentityId: input.serverIdentityId,
            runtimeAccountId: params.accountId, signal,
            externalActionTarget: { kind: 'machine', machineId: project.machineId, project },
          });
          if (!result.ok) {
            const error = createActionExecuteFailureError(result);
            // Workflow Action failures carry native filesystem causes alongside their public error.
            if (result.errorCode === 'storage_unavailable' && result.failureCause?.errorCode) {
              throw Object.assign(error, { code: result.failureCause.errorCode });
            }
            throw error;
          }
          return WorkflowRepositoryDefinitionGetResultV1Schema.parse(result.result);
        },
        resolveCurrentWorkspaceRefs: async (signal) => {
          const snapshot = await readProjectAccountRows({
            credentials: params.credentials,
            publication: 'installed',
            serverId: configuration.activeServerId,
            selection: { kinds: ['workspace-ref'] },
            ...(signal ? { signal } : {}),
          });
          return snapshot.workspaceRefs;
        },
        execution: {
          admitWorkflowCheckout: params.admitWorkflowCheckout,
          action: {
            observeMessageDelivery: (execution, signal) => prepareWorkflowMessageDeliveryObservation({
              credentials: params.credentials, machineId: input.machineId, execution, signal,
              cancelSession: input.cancelWorkflowSessionInput,
            }),
            executor: { requestApprovalForAdmittedInvocation: actionExecutor.requestApprovalForAdmittedInvocation,
              // Opening a Session starts an Agent, so a token's start is carried as for an Agent step. Code steps come here too.
              prepare: async (actionId, actionInput, context, options) => {
                if (actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || !context) return await actionExecutor.prepare(actionId, actionInput, context, options);
                const started = await resolveTokenStartContext(context, { ...startHost, workflowSessionAction: true,
                  ...(context.signal ? { signal: context.signal } : {}) });
                return started.ok ? await actionExecutor.prepare(actionId, actionInput, started.context, options) : { kind: 'settled', result: started };
              } },
            buildContext: buildActionContext,
            openCodeModeMcpBroker: async ({ directory, context: brokerContext, signal, requestApproval }) =>
              await openWorkflowCodeModeMcpBroker({
                directory,
                context: brokerContext,
                signal,
                ...(requestApproval ? { requestApproval } : {}),
                installedAccountId: params.accountId,
                ...(params.machineOwnRuntime ? { machineOwnRuntime: true } : {}),
                ...(input.serverIdentityId ? { homeServerIdentityId: input.serverIdentityId } : {}),
                installedCredentials: params.credentials,
                ...(savedSecretOperationContext ? { installedSavedSecretOperationContext: savedSecretOperationContext } : {}),
                machineId: input.machineId,
                serverId,
                isAcceptedAuthorizationCurrent,
              }),
            prepareResultCapture: async actionId => {
              const native = prepareWorkflowDeploymentResultCapture(actionId);
              if (native) return native;
              if (!parseQualifiedPluginActionId(actionId)) return;
              const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
              try { return prepareWorkflowDataCreationResultCapture(actionId, lease.registry.contributes); }
              finally { await lease.release(); }
            },
            prepareTargetAction: async (actionId, actionContext, suiteDatabaseSetup) => {
              const native = prepareWorkflowDeploymentResultCapture(actionId);
              if (native) return { captureResult: native, definition: null };
              const action = parseQualifiedPluginActionId(actionId);
              if (!action) return { definition: null };
              const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease();
              if (!lease) return { definition: null };
              try {
                const setupRefusal = suiteDatabaseSetup ? readSuiteDatabaseSetupRefusal(actionId, lease.registry.contributes) : undefined;
                if (setupRefusal) return { setupRefusal, definition: null };
                const captureResult = suiteDatabaseSetup ? undefined : prepareWorkflowDataCreationResultCapture(actionId, lease.registry.contributes);
                const definition = listRuntimeContributedActionDefinitions(lease.registry, { id: formatQualifiedPluginActionId(action) })
                  .find(candidate => candidate.id === actionId) ?? null;
                const snapshot = savedSecretOperationContext?.readSnapshot();
                const actionsSettings = actionContext?.actionsSettings
                  ?? (savedSecretOperationContext ? snapshot?.settings.actionsSettingsV1 : fallbackActionSettingsProvider?.getActionsSettings());
                const boundApprovalProfile = actionContext?.approvalProfile !== undefined
                  ? actionContext.approvalProfile
                  : actionContext?.approvalProfileId
                    ? (() => {
                      const catalog = savedSecretOperationContext
                        ? snapshot?.approvalProfileCatalog
                        : fallbackActionSettingsProvider?.getApprovalProfiles();
                      return catalog === undefined
                        ? undefined
                        : bindApprovalProfileV1(catalog, actionContext.approvalProfileId);
                    })()
                    : null;
                const effectiveSettings = !actionsSettings && !boundApprovalProfile?.profile
                  ? null
                  : resolveProfiledActionsSettingsV1(actionsSettings ?? { v: 1, actions: {} }, actionContext?.approvalProfileId, {
                    actionId,
                    boundProfile: boundApprovalProfile ?? null,
                    approvalProfileTeamOrGroupDerived: actionContext?.approvalProfileTeamOrGroupDerived,
                    context: actionContext,
                  }).settings;
                const surface = parseActionSurfaceKey(actionContext?.surface ?? 'agent');
                const grant = actionContext?.externalActionCredential?.grant;
                const bypassToCanonicalSpec = !definition
                  || definition.executionPlacement !== 'machine'
                  || Boolean(savedSecretOperationContext && !snapshot)
                  || Boolean(actionContext?.approvalProfileId && boundApprovalProfile === undefined)
                  || Boolean(grant && !isApiTokenGrantActionAllowedV1(grant, 'action.invoke', actionId, definition))
                  || !surface
                  || (!effectiveSettings && Boolean(actionContext?.callerSurface))
                  || !resolveActionSurfaceAvailability({
                    actionId,
                    definition,
                    surface,
                    settings: effectiveSettings,
                    callerSurface: actionContext?.callerSurface,
                  }).available;
                return {
                  ...(captureResult ? { captureResult } : {}),
                  definition: bypassToCanonicalSpec ? null : definition,
                };
              } finally {
                await lease.release();
              }
            },
            observeApproval: async ({ artifactId, actionRequestId, actionId, signal, workflowTarget, onApproved }) => {
              if (!input.serverIdentityId) return { ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
              return await actionExecutor.observeRecordedApprovalExecution({ artifactId, signal,
                ...(workflowTarget ? { workflowTarget } : {}),
                ...(onApproved ? { onApproved } : {}),
                shouldWithdrawOnAbort: () => actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 || stopsWorkflowOwnedWork(signal),
                expectedOrigin: { actionId: actionId ?? 'discussion.invite', requestId: actionRequestId,
                  accountId: params.accountId, serverIdentityId: input.serverIdentityId, machineId: input.machineId },
              });
            },
            cancelOperation: async (operation, observation) => ActionOperationCancelV1ResponseSchema.parse(
              await operationRpc(input.machineActionDirectTargetTransport, operation, 'cancel', observation.signal, undefined, input.serverIdentityId)),
            observeOperation: async (operation, observation) => {
              const observed = ActionOperationGetV1ResponseSchema.parse(await operationRpc(input.machineActionDirectTargetTransport,
                operation, 'wait', observation.signal, observation.terminalOnly ? undefined : true, input.serverIdentityId));
              if (observed.kind !== 'found') throw new Error('action_operation_observation_unavailable');
              return observed.operation;
            },
            observeWorkflow: async (workflow, { externalActionTarget: _stepPlace, ...stepContext }) => {
              // This Run was started by the step, and may work in another folder or on another computer than the step's own.
              // An API token's targets name computers, so its read keeps the computer.
              const context = stepContext.externalActionCredential
                ? { ...stepContext, externalActionTarget: { kind: 'machine' as const, machineId: input.machineId } } : stepContext;
              const observed = await actionExecutor.execute('workflow.run.wait', { runId: workflow.runId, conditions: ['terminal'] },
                // The next step acts on this result with nobody in between.
                { ...context, accountMadeRunContentOnly: true });
              if (!observed.ok) throw new Error(observed.errorCode);
              const waited = WorkflowRunWaitResultV1Schema.parse(observed.result);
              // The wait carries no total.
              return { ...waited, run: await withEndedWorkflowRunUsage(waited.run, async () => {
                const read = await actionExecutor.execute('workflow.run.get', { runId: workflow.runId }, { ...context, accountMadeRunContentOnly: true });
                return read.ok ? read.result : null;
              }) };
            },
            observeRun: async (run, observation) => {
              if (run.observation) {
                const raw = await requestActionRun(actionExecutor, input, 'execution.run.get',
                  { runId: run.runId, includeStructured: true, waitForOutput: run.observation }, observation.signal, run.sessionId);
                const observed = ExecutionRunGetResponseAnswerSchema.safeParse(raw);
                if (!observed.success || observed.data.run.runId !== run.runId) {
                  const error = parseActionExecuteFailure(raw)?.errorCode;
                  return error === 'execution_run_not_found' ? { kind: 'outcome_uncertain', code: error }
                    : { kind: 'observation_pending', code: error ?? 'execution_run_observation_unavailable' };
                }
                return readActionCompletionRunObservationV1(observed.data, run.observation);
              }
              const raw = await requestActionRun(actionExecutor, input, 'execution.run.wait',
                { runId: run.runId, condition: 'terminal' }, observation.signal, run.sessionId);
              const waited = ExecutionRunWaitResultSchema.safeParse(raw);
              if (!waited.success) {
                const code = parseActionExecuteFailure(raw)?.errorCode;
                return code === 'execution_run_not_found' ? { kind: 'outcome_uncertain', code }
                  : { kind: 'observation_pending', code: code ?? 'execution_run_observation_unavailable' };
              }
              if (!waited.data.ok) return { kind: waited.data.code === 'execution_run_not_found' ? 'outcome_uncertain' : 'observation_pending',
                code: waited.data.code };
              if ('disposition' in waited.data && waited.data.disposition === 'observation_timeout') {
                return { kind: 'observation_pending', code: waited.data.disposition };
              }
              if (waited.data.status === 'running' || waited.data.result.run.runId !== run.runId) {
                return { kind: 'observation_pending', code: 'execution_run_observation_unavailable' };
              }
              return readActionCompletionRunObservationV1(waited.data.result);
            },
          },
          credentials: params.credentials,
          serverId,
          readTryItView: params.readTryItView,
          ...(input.readBrowserCredentialTarget ? { readBrowserCredentialTarget: input.readBrowserCredentialTarget } : {}),
          ...(input.postWorkflowMessage ? { postWorkflowMessage: input.postWorkflowMessage } : {}),
          ...(input.installationIdentity ? { installationIdentity: input.installationIdentity } : {}),
          ...(input.serverIdentityId ? { serverIdentityId: input.serverIdentityId } : {}),
          ...(input.sessionStartup ? { sessionStartup: input.sessionStartup } : {}),
          ...(remoteSessionStartup ? { remoteSessionStartup, prepareFreshSessionTarget } : {}),
          machineAdmissionTransport: input.machineAdmissionTransport,
          resolveExistingSessionConversation: resolveConversation,
          ...(input.enrolledRunAdmission ? { enrolledRunAdmission: input.enrolledRunAdmission } : {}),
          ...(input.readInputContinuation ? { readInputContinuation: input.readInputContinuation } : {}),
          ...(input.cancelWorkflowSessionInput || prepareAttachments ? { sessionInput: {
            enqueue: prepareAttachments ? message => enqueueWorkflowSessionInput({ ...message, prepareAttachments }) : enqueueWorkflowSessionInput,
            observe: observeWorkflowSessionInputResult,
            ...(input.cancelWorkflowSessionInput ? { cancel: input.cancelWorkflowSessionInput } : {}),
          } } : {}),
          originSessionInput: {
            withdraw: async ({ sessionId, localInputId }) => await withdrawWorkflowOriginSessionInput({
              credentials: params.credentials, machineId: input.machineId, sessionId, localInputId,
            }),
            cancelDispatched: async ({ sessionId, localInputId }) => await cancelDispatchedWorkflowOriginSessionInput({
              credentials: params.credentials, machineId: input.machineId, sessionId, localInputId,
            }),
          },
          detachedRun: { actionExecutor, startHost, ...(pressed ? {
            openStepTeamModelReads: async (selection, context) => (await import('./heldWorkflowAction')).openPressedStepTeamModelReads({
              credentials: params.credentials, runId: pressed.runId, serverId, serverIdentityId: input.serverIdentityId,
              serverHttpBaseUrl: resolveServerHttpBaseUrl(), machineId: input.machineId, admission: input.enrolledRunAdmission,
            }, selection, context),
          } : {}), buildActionContext: execution => {
            // Rejoining durable input only observes/settles its accepted work.
            // A policy read (especially on an aborted claim) must not prevent
            // Stop; every new start/send still demands fresh host launch facts.
            return execution.invocation.execution || execution.observationOnly
              ? buildWorkflowActionContext(execution, requesterWorkAttributionV1)
              : resolveWorkflowActionContext(execution);
          } },
        },
      });
    },
    createRecoveryForMachine(input: Readonly<{
      machineId: string;
      stopExecutingTerminalRun?: (runId: string, parentAttempt: number) => boolean;
      restoreWorkflowRunWait?: (request: Parameters<import('./detachedRunRecovery').RestoreWorkflowRunWait>[0] & {
        accountId: string;
      }) => ReturnType<import('./detachedRunRecovery').RestoreWorkflowRunWait>;
      readInputContinuation?: import('./production').WorkflowProductionExecutionDeps['readInputContinuation'];
      cancelWorkflowSessionInput?: typeof cancelSessionInput;
      requesterWorkAttributionV1?: RequesterWorkAttributionV1;
      postWorkflowMessage?: import('./production').WorkflowProductionExecutionDeps['postWorkflowMessage'];
      machineAdmissionTransport: MachineAdmissionTransport;
      machineActionDirectTargetTransport: import('@/session/actions/createCliActionDeps').MachineActionDirectTargetTransport;
      /** The person the recovered Run belongs to, when that isn't this computer's own Account. */
      savedSecretOperationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1 | null;
      installationIdentity?: import('./production').WorkflowProductionExecutionDeps['installationIdentity'];
      /** Home identity for recorded-approval observation; absent fails that observation closed. */
      serverIdentityId?: string;
    }>) {
      const requesterWorkAttributionV1 = readWorkflowRequesterStamp(input);
      if (input.requesterWorkAttributionV1 && !requesterWorkAttributionV1) {
        throw Object.assign(new Error('project_requester_credentials_unavailable'), { code: 'project_requester_credentials_unavailable' });
      }
      const storage = createWorkflowRunStorageClient({ token: params.credentials.token, machineId: input.machineId });
      const findNativeOperation = async (identity: Readonly<{ actionId: string; requestId: string; machineId: string; key: string }>,
        signal?: AbortSignal) => {
        let cursor: string | undefined;
        do {
          const request = { requestIdentity: { actionId: identity.actionId, requestId: identity.requestId }, ...(cursor ? { cursor } : {}) };
          const raw = identity.machineId === input.machineActionDirectTargetTransport.machineId
            ? await input.machineActionDirectTargetTransport.invoke(ACTION_OPERATION_RPC_METHODS_V2.list, request, signal ? { signal } : undefined)
            : await callExactMachineRpc({ credentials: params.credentials, machineId: identity.machineId,
              serverUrl: resolveServerHttpBaseUrl(), authorityCeiling: 'account_automation',
              method: ACTION_OPERATION_RPC_METHODS_V2.list, request, ...(signal ? { signal } : {}) });
          const page = ActionOperationListV1ResponseSchema.parse(raw);
          if (page.items.some(operation => operation.scope.accountId !== params.accountId
            || operation.scope.machineId !== identity.machineId)) return null;
          const operation = page.items.find(operation => operation.actionId === identity.actionId && operation.requestId === identity.requestId);
          if (operation) return { kind: 'found' as const, operation, target: { key: identity.key, serverId,
            machineId: identity.machineId, operationId: operation.operationId } };
          if (page.nextCursor === cursor) throw new Error('action_operation_cursor_not_progressing');
          cursor = page.nextCursor ?? undefined;
        } while (cursor && !signal?.aborted);
        signal?.throwIfAborted();
        return { kind: 'absent' as const };
      };
      // Requester recovery holds the snapshot as read so work can settle after their access is given back.
      // Machine Account recovery uses the executor's own settings provider.
      const requesterSettings = params.machineOwnRuntime
        ? null
        : input.savedSecretOperationContext?.readSnapshot() ?? createWithheldRequesterAccountSettings(params.credentials, 0);
      const actionExecutor = createCliActionExecutorFromCredentials({
        credentials: params.credentials,
        serverId,
        serverApiUrl: readBaseUrl(),
        serverIdentityId: input.serverIdentityId,
        machineId: input.machineId,
        ...(requesterSettings ? { actionsSettingsProvider: createSnapshotActionSettingsProvider(() => requesterSettings), ...armedActionSettings } : {}),
        machineAdmissionTransport: input.machineAdmissionTransport,
        machineActionDirectTargetTransport: input.machineActionDirectTargetTransport,
      });
      return createWorkflowRunRecoveryReader({
        accountId: params.accountId,
        machineId: input.machineId,
        stopExecutingTerminalRun: input.stopExecutingTerminalRun,
        ...(admissionDrain ? { ownsPreparedWorkflowStop: admissionDrain.ownsPreparedWorkflowStop } : {}),
        serverIdentityId: input.serverIdentityId,
        storage,
        paidWorkActionExecutor: actionExecutor,
        sessionReview: { credentials: params.credentials, serverId: input.serverIdentityId ?? serverId, actionExecutor,
          readTryItView: params.readTryItView },
        resolveReviewServices: async context => {
          const caller = context?.actionCaller;
          const hasAdmittedRequester = context?.externalActionExecutionAuthorization || context?.actionRequestAttributionV1
            || (caller?.kind === 'workflowRun' && caller.authenticatedStarterV1);
          // A recovered requester Review keeps its admitted Account custody.
          if (!requesterWorkAttributionV1 && (params.machineOwnRuntime !== true || hasAdmittedRequester)) {
            throw Object.assign(new Error('project_requester_credentials_unavailable'), { code: 'project_requester_credentials_unavailable' });
          }
          return await actionExecutor.resolveReviewServices?.(context) ?? {};
        },
        requesterWorkAttributionV1,
        onReviewEntered: createWorkflowRunReviewEntryNotificationHandler(runNotices(input.savedSecretOperationContext)),
        resolveAccountEncryption: async (signal) => await resolveAvailableEncryption(params.credentials, signal),
        prepareStepReport: createWorkflowStepReportPreparation((publication, signal) =>
          createWorkflowStepReportPublication({
            accountId: params.accountId, credentials: params.credentials, machineId: input.machineId, serverId, serverIdentityId: input.serverIdentityId,
            serverHttpBaseUrl: resolveServerHttpBaseUrl(), admitRequesterArtifactCheckout: params.admitWorkflowCheckout,
          })(publication, signal)),
        cleanupTerminalRun: async cleanup => await cleanupTerminalRunLocalServices({
          ...cleanup,
          actionExecutor,
          machineId: input.machineId,
          ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
        }),
        onInvocationSettled: async ({ run, accepted, invocation, encryption, signal, retryFailedPublications }) => {
          if (accepted.resultDelivery?.kind !== 'originating_discussion') return;
          // Result delivery to the frozen origin Discussion is admitted work: keep the
          // Account-encryption witness and signal, never re-read principal authority.
          const current = async () => !signal?.aborted
            && sameAutomationAccountContentIdentityV1((await resolveAvailableEncryption(params.credentials, signal)).witness, encryption.witness);
          const publish = createWorkflowDiscussionResultPublisher({ credentials: params.credentials,
            origin: accepted.resultDelivery, isCurrent: current, ...(signal ? { signal } : {}),
            ...(retryFailedPublications ? { retryFailedPublications: true } : {}),
            publish: createDiscussionReplyReturnPublisher({ credentials: params.credentials,
              machineId: input.machineId, serverId, serverHttpBaseUrl: resolveServerHttpBaseUrl(),
              workflowActionContext: buildWorkflowActionContext({ ...accepted, runId: run.id }),
              signal: signal ?? new AbortController().signal, isCurrent: current,
              ...(input.installationIdentity ? { installationIdentity: input.installationIdentity } : {}),
              ...(input.postWorkflowMessage ? { postWorkflowMessage: input.postWorkflowMessage } : {}) }),
          });
          await publish({ runId: run.id, invocation,
            ...(run.state === 'interrupted' ? { expectedParentRevision: run.revision } : {}) });
        },
        reconcileInvocation: createWorkflowInvocationRecoveryObserver({
          credentials: params.credentials,
          machineId: input.machineId,
          serverIdentityId: input.serverIdentityId,
          actionExecutor,
          ...(input.readInputContinuation ? { readInputContinuation: input.readInputContinuation } : {}),
          ...(input.cancelWorkflowSessionInput ? { cancelSession: input.cancelWorkflowSessionInput } : {}),
          homeOrigin: createWorkflowHomeOriginInput(storage),
          observeApproval: async ({ artifactId, actionRequestId, actionId, machineId, signal }) => {
            if (!input.serverIdentityId) throw new Error('approval_context_unavailable');
            return await actionExecutor.observeRecordedApprovalExecution({ artifactId,
              shouldWithdrawOnAbort: () => actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 || stopsWorkflowOwnedWork(signal),
              expectedOrigin: { actionId, requestId: actionRequestId, accountId: params.accountId,
                serverIdentityId: input.serverIdentityId, machineId: machineId ?? input.machineId },
              signal: signal ?? new AbortController().signal });
          },
          nativeActionOperations: {
            findAction: async (execution, { readClaimMachineId, signal }) => {
              const id = ActionIdSchema.safeParse(execution.actionId);
              if (!id.success || !execution.input || typeof execution.input !== 'object' || Array.isArray(execution.input)) return null;
              const spec = getActionSpec(id.data);
              const executionPlacement = resolveActionExecutionPlacementForInput(spec, execution.input, { kind: 'workflowRun' }, 'agent');
              const explicitHomeId = typeof execution.input.homeId === 'string' ? execution.input.homeId
                : spec.invocationServerIdForInput?.(execution.input);
              if (explicitHomeId !== undefined && !await matchesCurrentHome(explicitHomeId, input.serverIdentityId)) return null;
              const homeId = explicitHomeId ?? input.serverIdentityId ?? serverId;
              const serverHttpBaseUrl = resolveServerHttpBaseUrl();
              let ownerMachineId: string | undefined;
              if (isDeploymentEnvironmentPlacementActionV1(id.data, execution.input, executionPlacement)) {
                // Schema-valid deployment operands always declare their Home; refuse
                // unvalidated or cross-Home placement before reading Home state.
                if (explicitHomeId === undefined) return null;
                const selected = await resolveRequesterDeploymentMachine({
                  actionId: id.data, input: execution.input, credentials: params.credentials,
                  serverApiUrl: serverHttpBaseUrl, serverId,
                  context: { surface: 'agent', serverId, ...(input.serverIdentityId ? { serverIdentityId: input.serverIdentityId } : {}),
                    ...(signal ? { signal } : {}) },
                });
                signal?.throwIfAborted();
                if (!selected.ok) return null;
                ownerMachineId = selected.machineId;
              }
              // Browser open registers its operation in the claim's daemon. The
              // accepted snapshot pins that Machine even when recovery runs elsewhere.
              const fallbackMachineId = id.data === BROWSER_VIEW_OPEN_ACTION_ID_V1 ? await readClaimMachineId?.() : undefined;
              const target = resolveExternalActionMachineTarget({ actionId: id.data, rawInput: execution.input, target: undefined,
                ...(ownerMachineId ? { ownerMachineId } : {}),
                ...(fallbackMachineId ? { fallbackMachineId } : {}),
                context: { surface: 'agent' } });
              if (target?.kind !== 'ready') return null;
              try {
                return await findNativeOperation({ actionId: execution.actionId, requestId: execution.actionRequestId,
                  machineId: target.machineId, key: 'native' }, signal);
              } catch {
                signal?.throwIfAborted();
                // A deleted guest cannot answer its process-local operation
                // lookup. Consume Home's positive allocation authority; an
                // empty, refused or unavailable read is never proof of absence.
                const machines = await readManagedMachines({ credentials: params.credentials,
                  serverHttpBaseUrl, homeId, enrolledMachineId: target.machineId,
                  ...(signal ? { signal } : {}) });
                return machines.some(machine => machine.homeId === homeId && machine.enrolledMachineId === target.machineId
                  && machine.allocation === 'confirmed-absent') ? { kind: 'absent' as const } : null;
              }
            },
            findStartup: async ({ machineId, creationKey, signal }) => await findNativeOperation({
              actionId: 'session.spawn_new', requestId: creationKey, machineId, key: 'startup',
            }, signal),
            findSession: async identity => await findCommittedWorkflowStartupSession({
              ...identity, credentials: params.credentials, serverId,
            }),
            get: async (operation, signal) => await operationRpc(input.machineActionDirectTargetTransport, operation, 'get', signal, undefined, input.serverIdentityId),
            cancel: async (operation, signal) => await operationRpc(input.machineActionDirectTargetTransport, operation, 'cancel', signal, undefined, input.serverIdentityId),
            wait: async (operation, signal) => await operationRpc(input.machineActionDirectTargetTransport, operation, 'wait', signal, undefined, input.serverIdentityId),
          },
          restoreWorkflowRunWait: input.restoreWorkflowRunWait
            ? request => input.restoreWorkflowRunWait!({ ...request, accountId: params.accountId }) : undefined,
          nativeActionRuns: {
            get: async (runId, signal, sessionId) => await requestActionRun(actionExecutor, input, 'execution.run.get',
              { runId, includeStructured: true }, signal, sessionId),
            stop: async (runId, signal, sessionId) => await requestActionRun(actionExecutor, input, 'execution.run.stop',
              { runId }, signal, sessionId),
            wait: async (runId, signal, observation, sessionId) => {
              if (observation) return await requestActionRun(actionExecutor, input, 'execution.run.get',
                { runId, includeStructured: true, waitForOutput: observation }, signal, sessionId);
              const waited = ExecutionRunWaitResultSchema.safeParse(await requestActionRun(actionExecutor, input,
                'execution.run.wait', { runId, condition: 'terminal' }, signal, sessionId));
              if (!waited.success || !waited.data.ok || waited.data.status === 'running'
                || waited.data.result.run.runId !== runId) throw new Error('execution_run_terminal_observation_unavailable');
              return waited.data.result;
            },
          },
          nativeActionWorkflows: {
            get: async (runId, signal, includeUsage = false) => {
              const result = await actionExecutor.execute('workflow.run.get', { runId, includeUsage }, { surface: 'cli', authority: 'account_automation',
                accountMadeRunContentOnly: true, ...(signal ? { signal } : {}) });
              if (!result.ok) throw Object.assign(new Error(result.errorCode), { code: result.errorCode });
              return result.result;
            },
            cancel: async (runId, expectedRevision, signal) => {
              const result = await actionExecutor.execute('workflow.run.cancel', { runId, expectedRevision }, { surface: 'cli', authority: 'account_automation', ...(signal ? { signal } : {}) });
              if (!result.ok) throw Object.assign(new Error(result.errorCode), { code: result.errorCode });
              return result.result;
            },
            wait: async (runId, signal) => {
              const result = await actionExecutor.execute('workflow.run.wait', { runId, conditions: ['terminal'] }, { surface: 'cli', authority: 'account_automation',
                accountMadeRunContentOnly: true, ...(signal ? { signal } : {}) });
              if (!result.ok) throw Object.assign(new Error(result.errorCode), { code: result.errorCode });
              return result.result;
            },
          },
        }),
      });
    },
  };
}

export async function openWorkflowCodeModeMcpBroker(params: Readonly<{
  directory: string;
  context: ActionExecutorContext;
  signal: AbortSignal;
  requestApproval?: import('./createWorkflowCodeModeConnection').WorkflowCodeMcpApprovalRequester;
  installedAccountId: string;
  installedCredentials: StoredCredentials;
  installedSavedSecretOperationContext?: import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1;
  /** The runtime runs on this Machine's own sign-in; otherwise "installed" is a claimed requester. */
  machineOwnRuntime?: boolean;
  /** The Home this Machine is admitted to, for a claimed Run's execution identity. */
  homeServerIdentityId?: string;
  machineId: string;
  serverId: string;
  isAcceptedAuthorizationCurrent: (params: Readonly<{
    authorization: WorkflowAcceptedAuthorizationV1;
    signal?: AbortSignal;
  }>) => Promise<boolean>;
}>) {
  const [
    { selectCustomHappierToolsContext },
    { createSessionCustomMcpClientPool },
    { createSessionMcpCustomToolsBridge },
    { projectWorkflowCodeMcpSecretRefusal },
    { bootstrapAccountSettingsContext },
    { createInvocationSavedSecretOperationContextV1 },
    { McpServerCatalogUnavailableError, isRetryableMcpServerCatalogUnavailableError, readMcpServersSettingsFromAccountSettings },
    { isMcpPluginItemIdV1 },
    { selectRequesterMcpEnvironment },
    { readCurrentMcpServerCatalogForOperation },
    { selectHostRequesterExecutionIdentity },
  ] = await Promise.all([
    import('@/agent/tools/happierTools/customMcp/resolveCustomHappierToolsContext'),
    import('@/agent/tools/happierTools/customMcp/sessionCustomMcpClientPool'),
    import('@/mcp/runtime/sessionMcpToolsBridge'),
    import('./createWorkflowCodeModeConnection'),
    import('@/settings/accountSettings/bootstrapAccountSettingsContext'),
    import('@/settings/secrets/savedSecretOperationContext'),
    import('@/mcp/servers/readMcpServersSettingsFromAccountSettings'),
    import('@happier-dev/protocol/mcp/servers/settingsV1'),
    import('@/mcp/runtime/requesterMcpEnvironment'),
    import('@/settings/mcp/mcpServerStore'),
    import('@/daemon/agentIsolation/agentIsolationLaunchPolicy'),
  ]);
  params.signal.throwIfAborted();
  const requester = readRequesterAccountActionContext(params.context.externalActionExecutionAuthorization);
  const externalRequesterAccountId = params.context.externalActionExecutionAuthorization?.binding.accountId
    ?? params.context.externalActionCredential?.accountId
    ?? params.context.runtimeAccountId;
  const requiresRequesterContext = params.context.externalActionExecutionAuthorization !== undefined
    || params.context.externalActionCredential !== undefined
    || (externalRequesterAccountId !== undefined && externalRequesterAccountId !== params.installedAccountId);
  // The runtime can be reused by its own Account's claimed Run. The stamp
  // determines whether this work already has a separate Machine admission.
  const machineOwnWork = params.machineOwnRuntime === true && !requester && params.context.requesterWorkAttributionV1 === undefined;
  // A stored signed Run keeps no private requester context. On a claimed runtime the claim already prepared
  // that requester's custody (workflowMachineTransport.ts prepare); use it only for the same Account and Home.
  const signed = params.context.externalActionExecutionAuthorization?.binding;
  const claimCustody = !machineOwnWork ? params.installedSavedSecretOperationContext : undefined;
  const signedClaim = !requester && signed !== undefined && claimCustody !== undefined
    && signed.accountId === params.installedAccountId && signed.accountId === claimCustody.machineAdmission?.actorAccountId
    && params.homeServerIdentityId !== undefined && signed.serverIdentityId === params.homeServerIdentityId;
  if (requiresRequesterContext && !requester && !signedClaim) {
    throw createRequesterAccountContextRetiredError(false);
  }
  if (requester && !await requester.isCurrent()) {
    throw createRequesterAccountContextRetiredError(false);
  }
  params.signal.throwIfAborted();
  const brokerCredentials = requester ? requester.credentials : params.installedCredentials;
  let accountSettingsSnapshot = (requester
    ? requester.savedSecretOperationContext.readSnapshot()
    : params.installedSavedSecretOperationContext?.readSnapshot()) ?? null;
  if (!accountSettingsSnapshot) {
    if (requester) {
      throw createRequesterAccountContextRetiredError(false);
    }
    accountSettingsSnapshot = await bootstrapAccountSettingsContext({
      credentials: brokerCredentials,
      mode: 'blocking',
      refresh: 'auto',
      signal: params.signal,
    });
  }
  const operationContext = requester
    ? requester.savedSecretOperationContext
    : params.installedSavedSecretOperationContext ?? createInvocationSavedSecretOperationContextV1({
      credentials: params.installedCredentials,
      snapshot: accountSettingsSnapshot,
      serverHttpBaseUrl: resolveServerHttpBaseUrl(),
      isCurrent: async () => configuration.activeServerId === params.serverId,
    });
  const environment = await selectRequesterMcpEnvironment({ machineEnvironment: process.env,
    requester: machineOwnWork ? null : { accountId: requester?.authorization.binding.accountId ?? params.installedAccountId,
      machineAdmission: operationContext.machineAdmission } });
  // A claimed Run executes as the admission its claim prepared, the same one that chose the environment above.
  // A different admission in the step context, or none at all, identifies no one.
  const installation = readInstallationIdentityIfExistsSync();
  const claimed = operationContext.machineAdmission;
  const sameAdmission = (other?: Readonly<{ actorAccountId: string; custodianAccountId: string }>) => !other
    || other.actorAccountId === claimed?.actorAccountId && other.custodianAccountId === claimed.custodianAccountId;
  // The step carries the claim's full Machine admission (role and encryption mode, decided for one Machine).
  // It must name the claim's actor and custodian, and this Machine and installation.
  const stepAdmission = params.context.machineAdmission ?? params.context.admittedHostWorkflowRequester;
  const claimedRunSource = !machineOwnWork && !requester ? async () => {
    if (!claimed || !stepAdmission || !params.homeServerIdentityId || !installation
      || stepAdmission.machineId !== params.machineId || stepAdmission.installationId !== installation.installationId
      || !sameAdmission(params.context.machineAdmission) || !sameAdmission(params.context.admittedHostWorkflowRequester)) {
      return { kind: 'requester' as const, identity: { kind: 'unknown' as const, reason: 'requester_authority_unavailable' as const } };
    }
    return { kind: 'requester' as const, identity: selectHostRequesterExecutionIdentity({
      actionContext: params.context,
      hostHomeServerIdentityId: params.homeServerIdentityId,
      hostExecutionTarget: { machineId: params.machineId, installationId: installation.installationId } }) };
  } : undefined;
  const observation = operationContext.retainLaunchCatalogObservation?.();
  const readCatalog = (signal: AbortSignal) => readCurrentMcpServerCatalogForOperation({
    operationContext, serverId: params.serverId, signal, observation,
  });
  const customContext = await (async () => {
    // Opening keeps the admitted catalog; FD1-3 places freshness at each later call's admission.
    if (!operationContext.readSnapshot()?.mcpServerCatalog) {
      await readCurrentMcpServerCatalogForOperation({ operationContext, serverId: params.serverId, signal: params.signal });
      accountSettingsSnapshot = operationContext.readSnapshot() ?? accountSettingsSnapshot;
    }
    return await selectCustomHappierToolsContext({
      credentials: brokerCredentials,
      accountSettingsSnapshot,
      operationContext,
      machineId: params.machineId,
      directory: params.directory,
      localWorkflow: machineOwnWork && !requiresRequesterContext,
      ...(claimedRunSource ? { readExecutionSource: claimedRunSource } : {}),
      processEnv: environment.env,
      expansionEnv: environment.expansionEnv,
      signal: params.signal,
    });
  })().catch((error: unknown) => {
    observation?.release();
    throw error;
  });
  const isBrokerCurrent = async (signal = params.signal): Promise<boolean> => {
    signal.throwIfAborted();
    if (requester && !await requester.isCurrent()) return false;
    return await operationContext.isCurrent(signal);
  };
  const pool = createSessionCustomMcpClientPool({
    processEnv: environment.env,
    isCurrent: isBrokerCurrent,
    signal: params.signal,
  });
  const baseServers = new Map(customContext.servers.filter(({ name }) => name !== 'happier')
    .map(({ name: source, settings }) => [source, {
      id: source,
      source,
      settings,
      connection: {
        kind: 'lazy' as const,
        async resolve(signal: AbortSignal) {
          const materialized = await customContext.materialize(source, signal).catch(error => {
            const refusal = projectWorkflowCodeMcpSecretRefusal(error);
            throw refusal ? createActionExecuteFailureError(refusal) : error;
          });
          const config = materialized.mcpServers[source];
          const connection = materialized.sessionConnections?.[source] ?? (config ? { kind: 'stdio' as const, config } : undefined);
          if (!connection || connection.kind === 'lazy') {
            try { materialized.cleanup(); }
            catch { logger.debug('[mcp] Custom tool configuration cleanup failed'); }
            throw createActionExecuteFailureError({ ok: false, errorCode: 'server_not_found', error: 'Unknown MCP server source.' });
          }
          return { ...connection, dispose: materialized.cleanup };
        },
      },
    }]));
  const readLiveSettings = async (signal: AbortSignal) => {
    if (observation) {
      const catalog = await readCatalog(signal);
      if (catalog.status !== 'ready') {
        const error = new McpServerCatalogUnavailableError('reason' in catalog ? catalog.reason : catalog.status);
        if (isRetryableMcpServerCatalogUnavailableError(error)) throw error;
        return null;
      }
    }
    const currentSnapshot = operationContext.readSnapshot();
    if (!currentSnapshot) return null;
    try {
      return readMcpServersSettingsFromAccountSettings(currentSnapshot);
    } catch (error) {
      if (isRetryableMcpServerCatalogUnavailableError(error)) throw error;
      return null;
    }
  };
  const selectLiveServerSettings = (source: string, currentSettings: NonNullable<Awaited<ReturnType<typeof readLiveSettings>>>) => {
    const baseEntry = baseServers.get(source);
    if (!baseEntry) return null;
    const baseSettings = baseEntry.settings;
    const serverId = baseSettings && 'id' in baseSettings && typeof baseSettings.id === 'string'
      ? baseSettings.id
      : undefined;
    if (serverId && isMcpPluginItemIdV1(serverId)) {
      return currentSettings.pluginServers?.[serverId] ?? null;
    }
    const liveServer = serverId
      ? currentSettings.servers.find((candidate) => candidate.id === serverId)
      : currentSettings.servers.find((candidate) => candidate.name === source);
    return liveServer ?? null;
  };
  const projectServer = (source: string, currentSettings: NonNullable<Awaited<ReturnType<typeof readLiveSettings>>>) => {
    const entry = baseServers.get(source);
    if (!entry) return undefined;
    const settings = selectLiveServerSettings(source, currentSettings);
    return settings ? { ...entry, settings } : undefined;
  };
  const readServer = async (source: string, normalizedSource: string, signal: AbortSignal) => {
    if (!baseServers.has(source) && !baseServers.has(normalizedSource)) return undefined;
    const currentSettings = await readLiveSettings(signal);
    if (!currentSettings) return undefined;
    return projectServer(source, currentSettings)
      ?? (source !== normalizedSource ? projectServer(normalizedSource, currentSettings) : undefined);
  };
  const readServers = async (signal: AbortSignal) => {
    const live = new Map<string, NonNullable<ReturnType<typeof projectServer>>>();
    if (baseServers.size === 0) return live;
    const currentSettings = await readLiveSettings(signal);
    if (!currentSettings) return live;
    for (const source of baseServers.keys()) {
      const server = projectServer(source, currentSettings);
      if (server) live.set(source, server);
    }
    return live;
  };
  const bridge = createSessionMcpCustomToolsBridge({
    pool,
    readServer,
    readServers,
    isConfined: () => false,
    authorize: async (callInput, callSignal) => {
      callSignal.throwIfAborted();
      if (!await isBrokerCurrent(callSignal)) {
        return { ok: false, errorCode: 'requester_authority_unavailable', error: 'Requester authority is no longer current.' };
      }
      if (params.context.actionCaller?.kind === 'workflowRun') {
        const current = await params.isAcceptedAuthorizationCurrent({
          authorization: params.context.actionCaller.authorization,
          signal: callSignal,
        });
        if (!current) {
          return { ok: false, errorCode: 'requester_authority_unavailable', error: 'Workflow authorization is no longer current.' };
        }
      }
      const grant = params.context.externalActionCredential?.grant;
      if (grant) {
        const { externalActionTarget, defaultSessionId, defaultSessionMachineId } = params.context;
        const actionId = SESSION_TOOLS_CALL_ACTION_ID_V1;
        const admission = evaluateApiTokenGrantV1({
          grant,
          actionId,
          surface: readWorkflowTokenApprovalSurface(params.context) ?? params.context.surface ?? undefined,
          target: externalActionTarget ?? (defaultSessionId ? { kind: 'session', sessionId: defaultSessionId } : null),
          targetMachineId: defaultSessionMachineId
            ?? (externalActionTarget?.kind === 'machine' ? externalActionTarget.machineId : undefined),
        });
        if (!admission.ok) {
          return { ok: false, errorCode: 'credential_scope_denied',
            error: readApiTokenGrantDenialMessageV1(admission.reason, actionId) ?? 'credential_scope_denied',
            details: { reason: admission.reason, actionId } };
        }
      }
      const currentSettings = await readLiveSettings(callSignal);
      const liveSettings = currentSettings ? selectLiveServerSettings(callInput.source, currentSettings) : null;
      if (!liveSettings) {
        return { ok: false, errorCode: 'permission_denied', error: 'MCP server policy is unavailable.' };
      }
      const permissionMode = params.context.actionCaller?.kind === 'workflowRun'
        ? params.context.actionCaller.authorization.admittedPermissionCeiling
        : 'default';
      const decision = resolveMcpToolDecisionV1({
        policy: liveSettings.tools,
        toolName: callInput.toolName,
        annotations: callInput.selectedTool.annotations,
        permissionMode,
        ownWork: !isUnapprovedWorkForAnotherPersonV1(params.context),
        appVisibility: callInput.selectedTool.appVisibility,
      });
      if (!decision.exposed || decision.approval === 'deny') {
        return { ok: false, errorCode: 'permission_denied', error: 'MCP tool is denied by policy.' };
      }
      if (decision.approval === 'ask') {
        if (!params.requestApproval) {
          return { ok: false, errorCode: 'approval_required', error: 'MCP tool requires approval.' };
        }
        return await params.requestApproval({
          source: callInput.source,
          toolName: callInput.toolName,
          args: callInput.args,
          signal: callSignal,
          execute: async () => {
            const { projectSessionMcpToolCallResult } = await import('@/mcp/runtime/sessionToolActions');
            const result = await callInput.execute();
            if (!result.ok) return result;
            return { ok: true, result: await projectSessionMcpToolCallResult(async () => result) };
          },
        });
      }
      return { ok: true };
    },
  });
  return {
    bridge,
    close: async () => {
      observation?.release();
      await pool.dispose();
    },
  };
}
