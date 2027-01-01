import { requiresLiveApprovalInput } from '../actions/specs/definition.js';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '../actions/actionSpecs.js';
import { parseRetainedApprovalActionInput } from './approvalActionInput.js';
import { isApprovalRequestV2TerminalStatus, isHistoricalPublishApprovalRequestV2, isSessionDiscussionApprovalPublicationV1, type ApprovalRequest, type ApprovalRequestV2, type StoredApprovalRequestV2 } from './approvalRequestV1.js';
import type { TargetActionApprovalRequestV1 } from './targetActionApprovalRequestV1.js';
import { ConfidentialActionInputReviewV1Schema } from './privateSecretContinuationV1.js';
import { InternalTaskWorkflowPlanCreateInputSchema } from '../actions/internalTaskActions.js';
import { readRecord } from '../inputs/inputRecords.js';
import { readWorkflowTaskTakeApprovalInvocationRecordIdV1 } from '../actions/executor/approvalOrigins.js';
import { isNativeSecretFillAction } from '../actions/executor/confidentialInputs.js';
import { DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1, isDeploymentChildRootActionIdV1 } from '../deployments/deploymentActionIdsV1.js';
import { HostReviewedChildrenPlanV1Schema } from '../actions/executor/hostReviewedChildrenV1.js';
import { isManagedRetainedControlInvocation } from '../machines/managed/actionsV1.js';
import { MANAGED_RETENTION_UPDATE_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { isMachinePresetFiniteOperationActionIdV1 } from '../machines/managed/machinePresetActionIdsV1.js';
import { isDeploymentEnvironmentUpdateNativeAdmissionV1, projectDeploymentNativeAdmissionV1 } from '../deployments/deploymentCandidatePublicationV1.js';
import { isPresentUserHostInvocation } from '../actions/invocationAuthority.js';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '../actions/externalActionApi.js';
import { isFromAnotherPersonV1 } from '../actions/actionRequestAttributionV1.js';
import { DiscussionSecondOpinionStartInputV1Schema } from '../discussions/secondOpinionActions.js';
import { DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1 } from '../discussions/idsV1.js';
import type { ActionExecutionPlacement } from '../actions/metadata.js';
import { ACTION_INVOKE_ACTION_ID_V1, isOriginalAccountAskActionIdV1, isSessionSpawnNewActionIdV1, SESSION_PERMISSION_RESPOND_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '../actions/internalTaskActionIdsV1.js';
import { SessionSpawnNewMachineActionInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import { isDaemonIndependentSessionRead } from '../actions/originalExecution.js';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { isDesignWorkArtifactUploadV1 } from '../artifacts/artifactActionsV1.js';
import { isPluginPermissionGrantRequestActionV1 } from '../plugins/permissions/actions.js';
import { requesterProviderConnectionReaderV1 } from '../providers/providerActionOwnershipV1.js';
import { WorkflowTriggerRunNowRequestV1Schema } from '../workflows/triggers/workflowTriggerActionsV1.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '../actions/workflowTriggerActionIds.js';
import { isRequesterAppSessionAccessActionIdV1 } from '../actions/actionIds.js';

export type ApprovalExecutor =
  | Readonly<{ kind: 'app'; placement: ActionExecutionPlacement }>
  | Readonly<{ kind: 'daemon'; machineId: string; sessionId?: string }>
  | Readonly<{ kind: 'live_invocation'; daemonMachineId?: string }>
  | Readonly<{ kind: 'unavailable'; reason: 'legacy_request' | 'invalid_input' | 'missing_machine' }>;

export function isTargetApproval(request: ApprovalRequest | TargetActionApprovalRequestV1): request is TargetActionApprovalRequestV1 {
  return 'kind' in request && request.kind === 'plugin_target_action';
}

/** Read the requester and Machine already admitted for this installed invocation. */
export function readSignedDesignUploadOrigin(
  origin: ApprovalRequestV2['executionOriginV1'],
): ApprovalRequestV2['executionOriginV1']['externalActionExecutionAuthorization'] {
  const authorization = origin.externalActionExecutionAuthorization;
  const binding = authorization?.binding;
  if (!binding || origin.caller.kind !== 'plugin' || binding.actionId !== ACTION_INVOKE_ACTION_ID_V1
    || binding.contributedActionId !== formatQualifiedPluginActionId({ pluginId: origin.caller.pluginId, localId: origin.caller.contributionLocalId })
    || origin.accountId !== binding.accountId || origin.serverIdentityId !== binding.serverIdentityId
    || origin.requestId !== binding.requestId || origin.machineId !== binding.machineId
    || origin.target?.kind !== 'machine' || binding.target.kind !== 'machine'
    || origin.target.machineId !== binding.machineId || binding.target.machineId !== binding.machineId) return undefined;
  return authorization;
}

/**
 * Nobody signed this Session's Workflow for the computer it runs on: that computer lacks its person's key and accounts.
 * Only their App holds both, so it starts the Workflow there itself. The disclosure tells it apart from a signed start
 * in a public read, which leaves the signature out.
 */
export function isRequesterAppWorkflowStartV1(request: Readonly<{ actionId: string; preview?: unknown;
  executionOriginV1?: Pick<StoredApprovalRequestV2['executionOriginV1'], 'caller' | 'target' | 'externalActionExecutionAuthorization'> }>): boolean {
  const origin = request.executionOriginV1;
  return request.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && origin?.caller.kind === 'session' && origin.target?.kind === 'machine'
    && !origin.externalActionExecutionAuthorization && readRecord(request.preview).requesterCredentialDisclosure !== undefined;
}

type SessionStartApproval = Pick<StoredApprovalRequestV2,
  'actionId' | 'actionArgs' | 'preview' | 'approval' | 'executionOriginV1' | 'deciderRequirement'>;

export function isRequesterAppCliSessionStartV1(request: SessionStartApproval): boolean {
  const origin = request.executionOriginV1;
  return origin.caller.kind === 'host' && origin.surface === 'cli'
    && !origin.externalActionExecutionAuthorization && !origin.externalActionInputSignature
    && isRequesterAppSessionStartV1(request);
}

/** Starts reviewed for a guest carry that person's picks from their own App. */
export function isRequesterAppSessionStartV1(request: SessionStartApproval): boolean {
  const origin = request.executionOriginV1;
  if (!isSessionSpawnNewActionIdV1(request.actionId) || origin.actionId !== request.actionId || request.approval?.flow !== 'deferred'
    || !origin.accountId || !origin.serverIdentityId || origin.target?.kind !== 'machine'
    || origin.principalId || origin.credentialId) return false;
  const selection = SessionSpawnNewMachineActionInputV2Schema.safeParse(request.actionArgs);
  const target = selection.data?.executionTarget;
  if (target?.machineId !== origin.target.machineId
    || (target.serverId !== origin.serverId && target.serverId !== origin.serverIdentityId)) return false;
  const disclosure = readRecord(readRecord(request.preview).requesterCredentialDisclosure);
  if (disclosure.disposition !== 'ordinary_requester' || disclosure.accountId !== origin.accountId
    || disclosure.machineId !== origin.target.machineId) return false;
  const binding = origin.externalActionExecutionAuthorization?.binding;
  return binding ? 'authentication' in binding && binding.accountId === origin.accountId
    && binding.custodianAccountId !== origin.accountId && binding.machineId === origin.target.machineId
    : origin.caller.kind === 'session' || (origin.caller.kind === 'host' && origin.surface === 'cli'
        && !origin.externalActionInputSignature && origin.authority === 'present_user'
        && request.deciderRequirement === 'person' && origin.machineId === origin.target.machineId);
}

/** The guest's exact, one-call proposal for their own App. */
export function isRequesterAppSessionAccessV1(request: Pick<StoredApprovalRequestV2,
  'actionId' | 'actionArgs' | 'preview' | 'approval' | 'executionOriginV1' | 'deciderRequirement' | 'status'>): boolean {
  const origin = request.executionOriginV1;
  return isRequesterAppSessionAccessActionIdV1(request.actionId) && readRecord(request.preview).requesterAppSessionAccess === true
    && request.deciderRequirement === 'person' && request.approval?.flow === 'deferred'
    && origin.actionId === request.actionId && !!origin.accountId && !!origin.serverIdentityId
    && origin.caller.kind === 'session' && (origin.surface === 'agent' || origin.surface === 'mcp')
    && origin.target?.kind === 'session' && origin.target.sessionId !== origin.caller.sessionId
    && (isApprovalRequestV2TerminalStatus(request.status) || readRecord(request.actionArgs).sessionId === origin.target.sessionId)
    && !origin.externalActionExecutionAuthorization && !origin.principalId && !origin.credentialId;
}

/** The requester and the installation that submitted the Ask belong to the same Account. */
export function readOwnSecondOpinionAskingMachineV1(binding: ExternalActionExecutionAuthorizationBindingV1 | undefined,
  accountId: string | undefined, sessionId: string | undefined): string | undefined {
  const origin = binding?.sessionActionOrigin;
  const source = binding?.sessionActionSource;
  if (!binding || !('authentication' in binding) || binding.actionId !== DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1
    || !accountId || binding.accountId !== accountId || binding.custodianAccountId !== accountId
    || !sessionId || origin?.caller.sessionId !== sessionId || !source
    || isFromAnotherPersonV1(origin.actionRequestAttributionV1, accountId)) return undefined;
  return source.machineId;
}

/** The deciding App starts the approved reviewers. The original Session remains the publisher. */
export function isRequesterAppSecondOpinionV1(request: Pick<StoredApprovalRequestV2,
  'actionId' | 'actionArgs' | 'preview' | 'approval' | 'executionOriginV1' | 'deciderRequirement' | 'status'>): boolean {
  const origin = request.executionOriginV1;
  if (request.actionId !== DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1 || origin.actionId !== request.actionId
    || request.deciderRequirement !== 'person' || request.approval?.flow !== 'deferred'
    || readRecord(request.preview).requesterAppStartsReviewers !== true
    || origin.caller.kind !== 'session' || (origin.surface !== 'agent' && origin.surface !== 'mcp')
    || !origin.accountId || !origin.machineId || !origin.serverIdentityId
    || origin.principalId || origin.credentialId
    || origin.externalActionExecutionAuthorization
       && readOwnSecondOpinionAskingMachineV1(origin.externalActionExecutionAuthorization.binding, origin.accountId, origin.caller.sessionId) !== origin.machineId
    || isFromAnotherPersonV1(origin.actionRequestAttributionV1, origin.accountId)) return false;
  if (isApprovalRequestV2TerminalStatus(request.status)) return true;
  const input = DiscussionSecondOpinionStartInputV1Schema.safeParse(request.actionArgs);
  return input.success && input.data.intent === 'ask' && input.data.confirmedPreview?.requesterAppStartsReviewers === true
    && input.data.confirmedPreview.publisher?.sessionId === origin.caller.sessionId
    && (input.data.publisherSessionId === undefined || input.data.publisherSessionId === origin.caller.sessionId);
}

/** This stored preview is authored by the executor reading the requester's exact saved check. */
export function isRequesterAppHostedCheckNowV1(request: Pick<StoredApprovalRequestV2,
  'actionId' | 'actionArgs' | 'preview' | 'approval' | 'executionOriginV1' | 'status'>): boolean {
  const origin = request.executionOriginV1;
  if (request.actionId !== WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID || origin.actionId !== request.actionId
    || request.approval?.flow !== 'deferred' || readRecord(request.preview).requesterAppHostedCheckNow !== true
    || origin.caller.kind !== 'session' || (origin.surface !== 'agent' && origin.surface !== 'mcp')
    || !origin.accountId || !origin.serverIdentityId || origin.principalId || origin.credentialId) return false;
  if (isApprovalRequestV2TerminalStatus(request.status)) return true;
  const input = WorkflowTriggerRunNowRequestV1Schema.safeParse(request.actionArgs);
  return input.success && input.data.checkTriggerId !== undefined;
}

/** Location, not admission: the chosen executor still runs ordinary Action admission. */
export function resolveApprovalExecutor(request: ApprovalRequest | TargetActionApprovalRequestV1): ApprovalExecutor {
  if (isTargetApproval(request)) {
    if (request.approvalInputCustody === 'live_only') {
      const origin = request.executionOriginV1;
      // A contextual Machine is not custody of an Account Action's live inputs.
      // An admitted daemon invocation keeps its placement or signed origin.
      const standaloneHost = (origin?.surface === 'cli' || origin?.surface === 'mcp') && origin.caller.kind === 'host'
        && !origin.externalActionExecutionAuthorization;
      const daemonMachineId = request.replayPlacement?.machineId.trim()
        ?? (standaloneHost ? undefined : origin?.machineId?.trim());
      return { kind: 'live_invocation', ...(daemonMachineId ? { daemonMachineId } : {}) };
    }
    const machineId = request.replayPlacement?.machineId.trim();
    return machineId ? { kind: 'daemon', machineId,
      ...(request.replayPlacement?.defaultSessionId ? { sessionId: request.replayPlacement.defaultSessionId } : {}) }
      : { kind: 'unavailable', reason: 'missing_machine' };
  }
  if (request.v !== 2) return { kind: 'unavailable', reason: 'legacy_request' };
  if (isHistoricalPublishApprovalRequestV2(request)) return { kind: 'unavailable', reason: 'invalid_input' };
  const actionId = request.actionId;
  const spec = getActionSpec(actionId);
  const origin = request.executionOriginV1;
  if (request.approval?.flow === 'blocking' && origin.surface === 'api'
    && isDesignWorkArtifactUploadV1(actionId, request.actionArgs)) {
    const authorization = readSignedDesignUploadOrigin(origin);
    if (authorization) return { kind: 'live_invocation', daemonMachineId: authorization.binding.machineId };
  }
  if (ConfidentialActionInputReviewV1Schema.safeParse(readRecord(request.preview).confidentialInputs).success) {
    return { kind: 'live_invocation', ...(origin.machineId ? { daemonMachineId: origin.machineId } : {}) };
  }
  // Private operands and blocking results retain their original waiter.
  // Deferred results execute at the captured origin and persist its safe receipt.
  if (requiresLiveApprovalInput(spec, request.actionArgs)
    || spec.approvalResultCustody === 'live_only' && request.approval?.flow !== 'deferred'
    // The person's value or Saved Secret selection is supplied only to the
    // authenticated confidential continuation, never to durable replay.
    || isNativeSecretFillAction(actionId)
    || request.approval?.flow === 'blocking'
      && (origin.surface === 'ui' || origin.surface === 'voice' || origin.surface === 'cli' || origin.surface === 'plugin')
      && (origin.caller.kind === 'host' || origin.caller.kind === 'plugin')) {
    const appOrTerminalInvocation = !origin.externalActionExecutionAuthorization
      && (origin.caller.kind === 'host' || origin.caller.kind === 'plugin')
      && (origin.surface === 'ui' || origin.surface === 'voice' || origin.surface === 'plugin' || origin.surface === 'cli'
        || origin.surface === 'mcp' && origin.caller.kind === 'host');
    // The installed Machine policy marks its Ask for a person. Any other blocking Ask stays with the host that is waiting on it.
    const retainedControllerPolicy = request.deciderRequirement === 'person'
      && origin.caller.kind === 'host'
      && origin.authority === 'account_automation'
      && isManagedRetainedControlInvocation(actionId, request.actionArgs);
    const daemonMachineId = (origin.caller.kind === 'plugin' || retainedControllerPolicy)
      && origin.target?.kind === 'machine'
      ? origin.target.machineId.trim()
      : appOrTerminalInvocation ? undefined : origin.machineId?.trim();
    return { kind: 'live_invocation', ...(daemonMachineId ? { daemonMachineId } : {}) };
  }
  const input = parseRetainedApprovalActionInput(spec, request.actionArgs);
  if (!input.success) return { kind: 'unavailable', reason: 'invalid_input' };
  if (readWorkflowTaskTakeApprovalInvocationRecordIdV1(origin)
    || (origin.caller.kind === 'workflowRun' && actionId === INTERNAL_TASK_CREATE_ACTION_ID_V1
      && InternalTaskWorkflowPlanCreateInputSchema.safeParse(input.data).success)) {
    const machineId = origin.machineId?.trim();
    return machineId ? { kind: 'daemon', machineId } : { kind: 'unavailable', reason: 'missing_machine' };
  }
  if (origin.caller.kind === 'plugin' && isPluginPermissionGrantRequestActionV1(actionId)) {
    // The effect needs the original installed publisher's proof, even for an
    // Account-only Action or an older approval that omitted the materialization.
    return origin.machineId ? { kind: 'daemon', machineId: origin.machineId }
      : { kind: 'unavailable', reason: 'missing_machine' };
  }
  // Stop consumes its exact native handle. The original Account keeps its Ask;
  // the deciding app delivers a new signed Stop instead of moving the Artifact
  // or disclosing Account credentials to the Service's Machine.
  if (isOriginalAccountAskActionIdV1(actionId)
    && origin.caller.kind === 'host'
    && !origin.machineId && !origin.externalActionExecutionAuthorization && !origin.principalId && !origin.credentialId
    && (origin.surface === 'cli' || origin.surface === 'mcp' || origin.surface === 'ui')) {
    return { kind: 'app', placement: resolveActionExecutionPlacementForInput(spec, input.data, origin.caller, origin.surface) };
  }
  // A Provider Action runs with the requester's own connection, which another person's Machine doesn't hold.
  // The deciding app sends it along and keeps the returned grant, as for the person's own switch.
  // That holds too when their terminal had already signed it for that Machine, which then asked.
  const signedProviderRequest = origin.externalActionExecutionAuthorization?.binding;
  if (requesterProviderConnectionReaderV1(actionId)?.(input.data) !== undefined && origin.caller.kind === 'host'
    && (!signedProviderRequest || signedProviderRequest.accountId !== signedProviderRequest.custodianAccountId)
    && !origin.principalId && !origin.credentialId
    && (origin.surface === 'cli' || origin.surface === 'mcp' || origin.surface === 'ui')) {
    return { kind: 'app', placement: resolveActionExecutionPlacementForInput(spec, input.data, origin.caller, origin.surface) };
  }
  if (isRequesterAppSessionAccessV1(request)) return { kind: 'app', placement: 'session' };
  if (isRequesterAppSecondOpinionV1(request)) return { kind: 'app', placement: 'account' };
  if (isRequesterAppHostedCheckNowV1(request)) return { kind: 'app', placement: 'account' };
  if (isRequesterAppWorkflowStartV1(request) || isRequesterAppSessionStartV1(request)) {
    return { kind: 'app', placement: resolveActionExecutionPlacementForInput(spec, input.data, origin.caller, origin.surface) };
  }
  // An unsigned host MCP answer is a proposal for the person, even with a
  // contextual Machine. The deciding app uses its existing Session permission
  // path. The original Artifact retains MCP provenance and exact operands.
  if (actionId === SESSION_PERMISSION_RESPOND_ACTION_ID_V1 && request.approval?.flow === 'deferred'
    && origin.surface === 'mcp' && origin.caller.kind === 'host' && origin.authority === 'account_automation'
    && origin.accountId && origin.serverIdentityId
    && !origin.externalActionExecutionAuthorization && !origin.principalId && !origin.credentialId) {
    return { kind: 'app', placement: 'session' };
  }
  // Workflow model invitations reserve a slot; the Workflow owns Session start.
  // Keep that caller on its daemon, just as Session publications keep theirs.
  // Ordinary Account proposals still belong to the deciding app.
  const placement = isSessionDiscussionApprovalPublicationV1(request)
    ? 'session'
    : actionId === 'discussion.invite' && origin.caller.kind === 'workflowRun'
      && origin.caller.discussionModelReservation
      ? 'machine' : resolveActionExecutionPlacementForInput(spec, input.data, origin.caller, origin.surface);
  // Native deployment roots, retained controls and finite preset operations return to their controller, including
  // public read projections that omit private replay authorization. The daemon
  // reads that custody from the original Artifact; location grants no authority.
  // Ordinary Account proposals keep their app executor.
  if ((isDeploymentChildRootActionIdV1(actionId)
      || actionId === 'deployments.environments.update'
        && isDeploymentEnvironmentUpdateNativeAdmissionV1(projectDeploymentNativeAdmissionV1(actionId, input.data))
      || actionId === 'deployments.targets.link' && !('contentArtifactId' in readRecord(input.data))
      || isManagedRetainedControlInvocation(actionId, input.data)
      || isMachinePresetFiniteOperationActionIdV1(actionId))
    && origin.target?.kind === 'machine') return { kind: 'daemon', machineId: origin.target.machineId };
  const signedOrigin = origin.externalActionExecutionAuthorization?.binding;
  if (actionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID && origin.caller.kind === 'session'
    && signedOrigin && 'authentication' in signedOrigin && signedOrigin.sessionActionOrigin
    && signedOrigin.actionId === actionId) {
    // The approval returns to the daemon admitted to execute this Run Now.
    // The Session source stays separate for custody and result delivery.
    return { kind: 'daemon', machineId: signedOrigin.machineId };
  }
  if (placement === 'account' && origin.target?.kind === 'machine') {
    // Trigger admission opens the exact contributed declaration on the
    // reviewed Machine, including the private subject-kind contract.
    if (actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID || actionId === WORKFLOW_TRIGGER_UPDATE_ACTION_ID) {
      const operands = readRecord(input.data);
      const trigger = readRecord(actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID ? operands.trigger : readRecord(operands.patch).trigger);
      if (trigger.kind === 'action' && Array.isArray(trigger.actionIds)
        && trigger.actionIds.some(id => parseQualifiedPluginActionId(id) !== null)) {
        return { kind: 'daemon', machineId: origin.target.machineId };
      }
    }
    // A signed SDK child retains the daemon that admitted its exact input
    // under the outer Action's proof. Deferred replay has no plugin waiter.
    if (origin.externalActionExecutionAuthorization
        && (origin.surface === 'plugin' && origin.caller.kind === 'plugin' && request.approval?.flow === 'deferred'
          || spec.originalExecution?.daemonIngressSurfaces?.some(surface => surface === origin.surface))
      || origin.principalId && origin.credentialId) {
      return { kind: 'daemon', machineId: origin.target.machineId };
    }
    const reviewed = HostReviewedChildrenPlanV1Schema.safeParse(readRecord(request.preview).hostReviewedChildren);
    // The Account root's reviewed native effects retain their original host.
    // App replay would discard the Machine custody needed by those children.
    // Home stores the reviewed "Keep", but only this host's signed parent may send it as a deployment's child.
    // A maintenance switch is the exception: Home admits each Domain write under its own root, which the App requests.
    if (actionId !== DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1 && reviewed.success && reviewed.data.children.some(child => typeof child.action === 'string'
      && (child.action === MANAGED_RETENTION_UPDATE_ACTION_ID_V1
        || resolveActionExecutionPlacementForInput(getActionSpec(child.action), child.input ?? child.scopeInput, origin.caller, origin.surface) === 'machine'))) {
      return { kind: 'daemon', machineId: origin.target.machineId };
    }
  }
  if (placement === 'account' || placement === 'client') return { kind: 'app', placement };
  const machineId = origin.machineId?.trim()
    || (origin.target?.kind === 'machine' ? origin.target.machineId.trim() : '');
  if (!machineId) {
    // A standalone Home read retains Session authority, but has no daemon
    // invocation to resume. The deciding app performs its ordinary admitted read.
    if (isDaemonIndependentSessionRead(spec) && origin.caller.kind === 'host'
      && (origin.surface === 'cli' || origin.surface === 'mcp')
      && !origin.externalActionExecutionAuthorization && !origin.principalId && !origin.credentialId) {
      return { kind: 'app', placement };
    }
    // A direct UI Ask has no originating daemon. Resume its built-in app
    // adapter; the reviewed operands still select the Machine/Session effect.
    // Signed, automated and retained invocations keep their existing custody.
    if (origin.surface === 'ui' && spec.surfaces.ui
      && isPresentUserHostInvocation({ ...origin, actionCaller: origin.caller })) {
      return { kind: 'app', placement };
    }
    return { kind: 'unavailable', reason: 'missing_machine' };
  }
  const sessionId = placement === 'session'
    ? origin.target?.kind === 'session' ? origin.target.sessionId
      : origin.sessionId ?? (origin.caller.kind === 'session' ? origin.caller.sessionId : undefined)
    : undefined;
  return { kind: 'daemon', machineId, ...(sessionId ? { sessionId } : {}) };
}
