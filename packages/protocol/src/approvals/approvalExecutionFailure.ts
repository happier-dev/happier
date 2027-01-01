import { DeploymentBackupReceiverFailureDetailsV1Schema } from '../deployments/deploymentBackupAnotherMachineV1.js';
import { readActionFailurePresentationV1 } from '../actions/actionFailurePresentation.js';
import { projectDatabaseReadAccessCreateApprovalRecoveryV1, readDatabaseChangeNotAppliedV1 } from '../actions/databaseActionMetadata.js';
import type { ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { ApprovalRequestConflictFailureDetailsV1Schema, ActionFailureCauseV1Schema, AccountActionHttpFailureDetailsV1Schema, ClientActionFailureDetailsV1Schema, ClientActionRpcFailureCodeV1Schema } from '../actions/actionExecutionResult.js';
import * as z from '../zodRuntimePolicy.js';
import { getActionSpec, resolveActionExecutionPlacementForInput } from '../actions/actionSpecs.js';
import { ActionIdSchema, REVIEW_APPLY_ACTION_ID_V1, SESSION_INPUT_HANDOFF_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, WorkflowActionIdV1Schema, isPluginDevLoopActionIdV1, type ActionId } from '../actions/actionIds.js';
import { readSessionReplyReturnFailureDetailsV1, readSessionReplyTimeoutFailureDetailsV1, SessionInputAdmissionResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { SessionSendMessageInputSchema } from '../actions/specs/session/messages.js';
import { SessionInputHandoffResultV1Schema } from '../sessions/messages/sessionInputHandoffV1.js';
import { SESSION_INPUT_TARGET_UNAVAILABLE_MESSAGE } from '../sessions/messages/sessionInputAdmissionRejectionV1.js';
import { ScmRepositoryFilesActionFailureV1Schema } from '../scm/repositoryFilesPullRequest.js';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { WorkflowActionFailureV1Schema, readActionStartTargetUnavailableDetailsV1 } from '../workflows/workflowProgressV1.js';
import { WorkflowMachineCommandRunnerOutputV1Schema, isAcceptedCommandExitCodeV1 } from '../workflows/commandOutputV1.js';
import { isFilesystemActionId } from '../actions/filesystemActionFamily.js';
import { DiagnosticsActionIdSchema, DiagnosticsActionOutputSchemas } from '../actions/diagnosticsActionFamily.js';
import { ACCOUNT_DELETE_ACTION_ID_V1 } from '../actions/accountLifecycleActionIdsV1.js';
import { ACCOUNT_LIFECYCLE_ACTION_INPUT_SCHEMAS } from '../actions/accountLifecycleActionFamily.js';
import { PROJECT_ACTION_INPUT_SCHEMAS_V1 } from '../actions/projectActionFamily.js';
import {
  ProjectWorkerNoAcceptanceFailureDetailsV1Schema,
  readProjectWorkerNoAcceptanceFailureV1,
} from '../actions/projectWorkerRefusal.js';
import {
  SavedSecretResourceActionErrorV1Schema,
  SharedSavedSecretDeleteInputV1Schema,
} from '../account/settings/savedSecretResourceActionsV1.js';
import { HomeAccountDeleteInputV1Schema } from '../home/governance/accounts.js';
import {
  AccountErasureDeploymentActionDetailsV1Schema,
  HomeGovernanceErrorV1Schema,
  projectAccountErasureDeploymentActionDetailsV1,
} from '../home/governance/errors.js';
import { DiscussionSecondOpinionStartResultV1Schema } from '../discussions/secondOpinionActions.js';
import { TEAM_CREATE_ACTION_ID_V1 } from '../teams/actionIdsV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import {
  PluginSettingsAdministrationActionIdV1Schema,
  PluginSettingsAdministrationActionOutputV1Schema,
  resolvePluginSettingsAdministrationTargetV1,
} from '../plugins/settingsAdministration.js';
import { readTeamCreationPolicyRefusalV1 } from '../teams/errors.js';
import { TeamCreateInputV1Schema } from '../teams/team.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { AccountSettingsMutationInvalidResultSchema } from '../account/settings/accountSettingMutationV1.js';
import { SettingsDeclarationActionInputSchemasV1 } from '../actions/settingsDeclarationActionFamily.js';
import { readAccountSettingDeclarationV1 } from '../actions/accountSettingDeclarations.js';
import {
  parseSessionBoardActionPortResultV1,
  parseStoredSessionBoardActionFailureV1,
} from '../sessions/board/actions.js';
import { SessionBoardActionIdV1Schema } from '../sessions/board/actionIds.js';
import { MachinePresetActionIdV1Schema, MachinePresetActionOutputSchemasV1 } from '../machines/managed/machinePresetActionsV1.js';
import { MANAGED_DELETE_ACTION_ID_V1 } from '../machines/managed/actionIdsV1.js';
import { ManagedDeleteActionResultV1Schema, ManagedMachineActionIdV1Schema, ManagedMachineActionOutputSchemasV1 } from '../machines/managed/actionsV1.js';
import { MachinePoolResolveResultV1Schema } from '../machines/pools/v1.js';
import { MachineReachabilityConfigureInputV1Schema, MachineReachabilityConfigureFailureDetailsV1Schema,
  MachineReachabilityBusyFailureDetailsV1Schema } from '../machines/reachability/actionsV1.js';
import { ProjectWorkerActionOutputSchemasV1 } from '../actions/specs/projectWorkers.js';
import { ActionOperationCancelV1ResponseSchema, ManagedNativeFailureDetailsV1Schema, FiniteCommandFailureDetailsV1Schema } from '../actions/operations/v1.js';
import { REVIEW_APPLY_FINDINGS_CHANGED_V1, ReviewApplyFindingsChangedDetailsV1Schema,
  ReviewFindingsApplyInputV1Schema } from '../reviews/reviewApplyV1.js';
import { ApprovalStaleFailureDetailsSchema, buildApprovalOriginFailure } from './approvalStaleReason.js';
import { isPluginErrorData } from '../plugins/errors.js';
import { AgentRuntimeJsonValueV1Schema } from '../runtime/agentSessionV1.js';
import { WidgetBindingResolutionV1Schema, WidgetInstanceActionInputSchemasV1 } from '../widgets/actionsV1.js';
import { WidgetInstanceActionIdV1Schema } from '../widgets/actionIdsV1.js';
import { isProviderActionIdV1, PROVIDER_ACTION_INPUT_SCHEMAS_V1 } from '../providers/providerActionsV1.js';
import { ProviderErrorV1Schema } from '../providers/errors.js';
import { failProviderActionV1 } from '../providers/refusalTextV1.js';
import { PluginIdSchema } from '../plugins/pluginId.js';
import { MarketplaceRegistryProfileRequirementV1Schema } from '../marketplace/marketplaceIndexV1.js';
import { PluginPublicationActionOutputSchemas } from '../actions/specs/pluginPublication.js';
import { DeploymentActionInputSchemasV1, DeploymentBackupFailureDetailsV1Schema, DeploymentTeardownStepV1Schema, DeploymentTeardownRefusalDetailsV1Schema, DeploymentTeardownEnvironmentPartialDetailsV1Schema, DeploymentMachineUnavailableV1Schema } from '../deployments/deploymentActionsV1.js';
import { DeploymentReceiptAcceptedResultV1Schema, DeploymentReceiptSettlementFailureDetailsV1Schema,
  readDeploymentReceiptFailureCodeV1 } from '../deployments/deploymentReceiptResultV1.js';
import { DeploymentTemplateInstantiateInputV1Schema, DeploymentTemplateInstantiationPartialV1Schema } from '../deployments/deploymentTemplateInstantiationV1.js';
import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { DeploymentInvalidV1Schema } from '../deployments/deploymentInvalidV1.js';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, deploymentOperationForRootActionV1, isDeploymentActionIdV1, isDeploymentBackupActionIdV1, isDeploymentDomainChildActionIdV1 } from '../deployments/deploymentActionIdsV1.js';
import { DeploymentDomainFailureDetailsV1Schema } from '../deployments/deploymentDomainV1.js';
import { BrowserAutomationActionResultV1Schema } from '../browser/automation/v1.js';
import { MachineRebootResultV1Schema } from '../actions/specs/machine/reboot.js';
import { DeploymentFailureRecoveryV1Schema, projectDeploymentDomainFailureStorageDetailsV1, readDeploymentMoveStorageFailureDetailsV1 } from '../deployments/deploymentFailureRecoveryV1.js';
import { DeploymentExecutionFailureDetailsV1Schema, DeploymentReviewConflictFailureDetailsV1Schema, DeploymentSourceAdmissionFailureV1Schema } from '../deployments/deploymentReceiptEventsV1.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { computeActionInputApprovalDigestV1 } from '../actions/decisionAuthority.js';
import { digestApprovalReceiptValueV1 } from './approvalReceiptFactsV1.js';
import { isApprovalRequestV2TerminalStatus } from './approvalRequestStatus.js';
import { OpenProjectInputV1Schema, OpenProjectRefusalV1Schema, projectOpenProjectRefusalV1 } from '../projects/openProjectV1.js';
import { PROJECT_COMPUTE_EXEC_ACTION_ID_V1, PROJECT_PREPARE_ACTION_ID_V1, PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '../actions/projectActionIdsV1.js';
import { PROJECT_ENVIRONMENT_BINDING_UNAVAILABLE, ProjectEnvironmentBindingFailureDetailsV1Schema } from '../actions/projectSetupConsentFailure.js';
import { LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1 } from '../local/services/actionIdsV1.js';
import {
  DaemonLocalServiceLauncherStartRequestV1Schema,
  DaemonLocalServiceLauncherStartResponseV1Schema,
  LocalServiceStartFailureDetailsV1Schema,
} from '../local/services/launcher/v1.js';
import type {
  ApprovalExecutionV2,
  ApprovalRequest,
  ApprovalRequestV2,
  StoredApprovalRequestV2,
} from './approvalRequestV1.js';
import type { ApprovalRequestPublicRead } from './approvalRequestPublicRead.js';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from './targetActionApprovalRequestV1.js';
import { isHistoricalPublishApprovalRequestV2 } from './approvalRequestV1.js';
import { RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
export { ApprovalStaleReasonSchema, ApprovalStaleFailureDetailsSchema, type ApprovalStaleReason, type ReportApprovalOriginStale } from './approvalStaleReason.js';

const ApprovalReplayOutcomeUnknownDetailsSchema = z.strictObject({ reasonCode: z.string().check(z.minLength(1)) });

function isSameApprovalHome(request: Readonly<{ executionOriginV1: Pick<ApprovalRequestV2['executionOriginV1'], 'serverId' | 'serverIdentityId'> }>, left: string, right: string): boolean {
  const origin = request.executionOriginV1;
  return left === right
    || left === origin.serverId && right === origin.serverIdentityId
    || left === origin.serverIdentityId && right === origin.serverId;
}

function parseStrictApprovalFailure(input: Readonly<{
  request: Readonly<{
    actionId: ActionId;
    actionArgs: unknown;
    executionOriginV1: Pick<ApprovalRequestV2['executionOriginV1'], 'serverId' | 'serverIdentityId' | 'sessionId' | 'target' | 'caller' | 'surface'>;
  }>;
  failure: ActionExecuteFailure;
}>, storedRead = false, admittedReceipt = false): ActionExecuteFailure | null {
  if (input.request.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
    const timeout = readSessionReplyTimeoutFailureDetailsV1(input.failure);
    const details = timeout ?? readSessionReplyReturnFailureDetailsV1(input.failure);
    if (details) {
      if (admittedReceipt) return { ...input.failure, details };
      const args = SessionSendMessageInputSchema.safeParse(input.request.actionArgs).data;
      const origin = input.request.executionOriginV1;
      const session = timeout?.inputMessageRef?.session;
      return args && 'reply' in args && args.reply === (timeout ? 'wait' : 'return')
        && (args.localId === undefined || args.localId === details.admission.localId)
        && (!session || (session.sessionId === (args.sessionId ?? origin.sessionId)
          && isSameApprovalHome(input.request, session.serverId, origin.serverId)))
        ? { ...input.failure, details } : null;
    }
  }
  const scmFilesFailure = ScmRepositoryFilesActionFailureV1Schema.safeParse({
    actionId: input.request.actionId, result: input.failure.details,
  });
  if (scmFilesFailure.success && scmFilesFailure.data.result.errorCode === input.failure.errorCode) {
    return { ...input.failure, details: scmFilesFailure.data.result };
  }
  if (input.request.actionId === REVIEW_APPLY_ACTION_ID_V1 && input.failure.errorCode === REVIEW_APPLY_FINDINGS_CHANGED_V1) {
    const details = ReviewApplyFindingsChangedDetailsV1Schema.safeParse(input.failure.details);
    if (!details.success) return null;
    if (admittedReceipt) return { ...input.failure, details: details.data };
    const args = ReviewFindingsApplyInputV1Schema.safeParse(input.request.actionArgs);
    const requestedIds = args.success && 'text' in args.data ? new Set(args.data.commentIds) : null;
    return requestedIds && details.data.commentIds.every(id => requestedIds.has(id))
      ? { ...input.failure, details: details.data } : null;
  }
  // A start refusal keeps which start check refused, for direct and nested starts alike.
  const startRefusal = input.failure.errorCode === 'target_unavailable'
    ? readActionStartTargetUnavailableDetailsV1(input.failure.details) : undefined;
  if (startRefusal) return { ...input.failure, details: startRefusal };
  const workflowRefusal = readActionFailurePresentationV1(input.failure.errorCode, input.failure.details);
  if (workflowRefusal) return { ...input.failure,
    details: workflowRefusal.startRefusal ?? (workflowRefusal.message === null ? undefined : { message: workflowRefusal.message }) };
  // The error already names the registry and package. The person needs them again to choose a profile.
  if (input.failure.errorCode === 'plugin_registry_profile_required' && isPluginDevLoopActionIdV1(input.request.actionId)) {
    const details = MarketplaceRegistryProfileRequirementV1Schema.safeParse(input.failure.details);
    return details.success ? { ...input.failure, details: details.data } : null;
  }
  if (input.failure.errorCode === 'approval_request_conflict') {
    const details = (storedRead ? createStoredReadSchema(ApprovalRequestConflictFailureDetailsV1Schema)
      : ApprovalRequestConflictFailureDetailsV1Schema).safeParse(input.failure.details);
    return details.success ? { ...input.failure, details: details.data } : null;
  }
  if (input.failure.errorCode === 'plugin_settings_revision_conflict'
    || input.failure.errorCode === 'plugin_secret_revision_conflict') {
    const actionId = PluginSettingsAdministrationActionIdV1Schema.safeParse(input.request.actionId);
    if (!actionId.success || getActionSpec(actionId.data).sideEffectClass !== 'write') return null;
    const parsed = PluginSettingsAdministrationActionOutputV1Schema.safeParse({
      ok: false, kind: actionId.data, errorCode: input.failure.errorCode,
      error: input.failure.error, details: input.failure.details,
    });
    if (!parsed.success || parsed.data.ok || !parsed.data.details) return null;
    const details = parsed.data.details;
    const secret = details.kind === 'secret_snapshot';
    if (secret !== (input.failure.errorCode === 'plugin_secret_revision_conflict')) return null;
    if (!admittedReceipt) {
      const { actionArgs } = input.request;
      try {
        const target = resolvePluginSettingsAdministrationTargetV1(actionId.data, actionArgs);
        if (!sameStrictJsonValue(details.target, target)) return null;
      } catch { return null; }
      const { localId, canonicalOrigin } = readRecord(actionArgs);
      if (secret && (details.localId !== localId
        || ('canonicalOrigin' in details ? details.canonicalOrigin : undefined) !== canonicalOrigin)) return null;
    }
    return { ...input.failure, details };
  }
  if (input.request.actionId === TEAM_CREATE_ACTION_ID_V1) {
    const refusal = readTeamCreationPolicyRefusalV1(input.failure.errorCode, input.failure.details);
    if (refusal) {
      const schema = storedRead ? createStoredReadSchema(TeamCreateInputV1Schema) : TeamCreateInputV1Schema;
      if (!admittedReceipt && !schema.safeParse(input.request.actionArgs).success) return null;
      return { ...input.failure, details: { error: input.failure.errorCode, details: refusal } };
    }
  }
  if (input.request.actionId === LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1) {
    const schema = storedRead ? createStoredReadSchema(LocalServiceStartFailureDetailsV1Schema) : LocalServiceStartFailureDetailsV1Schema;
    const details = schema.safeParse(input.failure.details);
    if (details.success) {
      const args = storedRead ? createStoredReadSchema(DaemonLocalServiceLauncherStartRequestV1Schema) : DaemonLocalServiceLauncherStartRequestV1Schema;
      return admittedReceipt || args.safeParse(input.request.actionArgs).success ? { ...input.failure, details: details.data } : null;
    }
  }
  const finiteCommand = (storedRead ? createStoredReadSchema(FiniteCommandFailureDetailsV1Schema)
    : FiniteCommandFailureDetailsV1Schema).safeParse(input.failure.details);
  if (finiteCommand.success) {
    const schema = getActionSpec(input.request.actionId).inputSchema;
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    return admittedReceipt || args.success ? { ...input.failure, details: finiteCommand.data } : null;
  }
  if (input.request.actionId === 'machines.command.run'
    && (input.failure.errorCode === 'command_failed' || input.failure.errorCode === 'command_cancelled')) {
    // The authorized command result stays in its approval's private custody;
    // safe Action Event evidence continues to carry only the outcome code.
    const details = (storedRead ? createStoredReadSchema(WorkflowMachineCommandRunnerOutputV1Schema)
      : WorkflowMachineCommandRunnerOutputV1Schema).safeParse(input.failure.details);
    const schema = getActionSpec(input.request.actionId).inputSchema;
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    if (args.success && details.success && input.failure.errorCode === 'command_failed') {
      const configuredCodes = (args.data as { successExitCodes?: readonly number[] }).successExitCodes;
      if (configuredCodes && isAcceptedCommandExitCodeV1(details.data.exitCode, configuredCodes)) {
        return null;
      }
    }
    return (admittedReceipt || args.success) && details.success ? { ...input.failure, details: details.data } : null;
  }
  if (input.request.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
    || WorkflowActionIdV1Schema.safeParse(input.request.actionId).success) {
    const workflow = (storedRead ? createStoredReadSchema(WorkflowActionFailureV1Schema) : WorkflowActionFailureV1Schema)
      .safeParse({ ok: false, errorCode: input.failure.errorCode, error: input.failure.error,
        ...(input.failure.details === undefined ? {} : { details: input.failure.details }),
        ...(input.failure.failureCause === undefined ? {} : { failureCause: input.failure.failureCause }) });
    if (workflow.success && 'details' in workflow.data && workflow.data.details !== undefined) {
      const schema = getActionSpec(input.request.actionId).inputSchema;
      const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
      return admittedReceipt || args.success ? { ...input.failure, details: workflow.data.details } : null;
    }
  }
  if (input.request.actionId === DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1) {
    const schema = DeploymentActionInputSchemasV1[DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1];
    const raw = input.failure.details;
    const details = (storedRead ? createStoredReadSchema(DeploymentBackupReceiverFailureDetailsV1Schema)
      : DeploymentBackupReceiverFailureDetailsV1Schema)
      .safeParse(raw && typeof raw === 'object' && 'receiver' in raw ? { receiver: raw.receiver } : null);
    if (details.success) {
      const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
      return admittedReceipt || args.success && 'destinationSetup' in args.data && args.data.destinationSetup?.machineId === details.data.receiver.machineId
        ? { ...input.failure, details: details.data } : null;
    }
  }
  if (isDeploymentBackupActionIdV1(input.request.actionId)) {
    const schema = DeploymentActionInputSchemasV1[input.request.actionId];
    const details = (storedRead ? createStoredReadSchema(DeploymentBackupFailureDetailsV1Schema)
      : DeploymentBackupFailureDetailsV1Schema).safeParse(input.failure.details);
    if (details.success) {
      const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
      return (admittedReceipt || args.success) && details.data.code === input.failure.errorCode
        ? { ...input.failure, details: details.data } : null;
    }
  }
  if (isDeploymentActionIdV1(input.request.actionId)) {
    const schema = DeploymentActionInputSchemasV1[input.request.actionId];
    const recovery = DeploymentFailureRecoveryV1Schema.safeParse(input.failure.details);
    if (recovery.success) {
      const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
      return admittedReceipt || args.success ? { ...input.failure, details: recovery.data } : null;
    }
  }
  if (input.request.actionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 && input.failure.errorCode === 'machine_unavailable') {
    const schema = DeploymentActionInputSchemasV1[input.request.actionId];
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    const details = (storedRead ? createStoredReadSchema(DeploymentMachineUnavailableV1Schema)
      : DeploymentMachineUnavailableV1Schema).safeParse(input.failure.details);
    if (!details.success) return null;
    if (admittedReceipt) return { ...input.failure, details: details.data };
    if (!args.success || args.data.controllerMachineId === null) return null;
    // Creation records its selected placement. Runtime-resolved placement belongs
    // to its admitted Environment and cannot be inferred from another Action's args.
    const selected = details.data.role === 'controller' ? [args.data.controllerMachineId]
      : details.data.role === 'build' ? [args.data.buildMachineId]
      : args.data.firstTargetLink?.machines.map(machine => machine.machineId) ?? [];
    return details.data.machineIds.every(machineId => selected.includes(machineId))
      ? { ...input.failure, details: details.data } : null;
  }
  if (input.request.actionId === 'deployments.teardown') {
    const schema = DeploymentActionInputSchemasV1[input.request.actionId];
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    const retirement = (storedRead ? createStoredReadSchema(DeploymentDomainFailureDetailsV1Schema)
      : DeploymentDomainFailureDetailsV1Schema).safeParse(input.failure.details);
    if (retirement.success && 'step' in retirement.data && retirement.data.step === 'removeDomain') {
      return admittedReceipt || args.success && retirement.data.environmentId === args.data.environmentId
        ? { ...input.failure, details: retirement.data } : null;
    }
    const removal = (storedRead ? createStoredReadSchema(DeploymentTeardownEnvironmentPartialDetailsV1Schema)
      : DeploymentTeardownEnvironmentPartialDetailsV1Schema).safeParse(input.failure.details);
    if (removal.success) {
      return admittedReceipt || args.success && removal.data.environmentId === args.data.environmentId
        ? { ...input.failure, details: removal.data } : null;
    }
    if (input.failure.errorCode === 'unsupported_action') {
      const details = (storedRead ? createStoredReadSchema(DeploymentTeardownRefusalDetailsV1Schema)
        : DeploymentTeardownRefusalDetailsV1Schema).safeParse(input.failure.details);
      return (admittedReceipt || args.success) && details.success ? { ...input.failure, details: details.data } : null;
    }
    const { ok: _ok, ...receipt } = DeploymentReceiptAcceptedResultV1Schema._zod.def.options[0].shape;
    const detailsSchema = z.strictObject({ ...receipt, step: DeploymentTeardownStepV1Schema,
      reason: DeploymentIdentifierV1Schema });
    const details = (storedRead ? createStoredReadSchema(detailsSchema) : detailsSchema).safeParse(input.failure.details);
    if (details.success) {
      const expectedCode = details.data.state === 'failed' ? 'deployment_failed'
        : details.data.state === 'outcome_unknown' ? 'outcome_unknown' : null;
      return (admittedReceipt || args.success && details.data.environmentId === args.data.environmentId)
        && expectedCode === input.failure.errorCode ? { ...input.failure, details: details.data } : null;
    }
  }
  if ((input.request.actionId === 'browser.automation.tap' || input.request.actionId === 'browser.automation.press')
    && input.failure.errorCode === 'policy_denied') {
    // The approved step stopped before a form. Whoever asked needs that form for its own question.
    const details = (storedRead ? createStoredReadSchema(BrowserAutomationActionResultV1Schema)
      : BrowserAutomationActionResultV1Schema).safeParse(input.failure.details);
    return details.success && details.data.interactionResult?.kind === 'form' ? { ...input.failure, details: details.data } : null;
  }
  if (input.request.actionId === 'machines.reboot') {
    const details = (storedRead ? createStoredReadSchema(MachineRebootResultV1Schema) : MachineRebootResultV1Schema).safeParse(input.failure.details);
    if (details.success) return { ...input.failure, details: details.data };
  }
  if (input.request.actionId === 'projects.open') {
    const args = (storedRead ? createStoredReadSchema(OpenProjectInputV1Schema) : OpenProjectInputV1Schema).safeParse(input.request.actionArgs);
    const details = (storedRead ? createStoredReadSchema(OpenProjectRefusalV1Schema) : OpenProjectRefusalV1Schema).safeParse(input.failure.details);
    return (admittedReceipt || args.success) && details.success && details.data.code === input.failure.errorCode
      ? { ...input.failure, details: details.data } : null;
  }
  if (input.request.actionId === DEPLOYMENT_TARGET_LINK_ACTION_ID_V1
    && input.failure.errorCode === 'deployment_move_has_local_data' && input.failure.effectAttempted === false) {
    const details = readDeploymentMoveStorageFailureDetailsV1(input.failure.errorCode, input.failure.details);
    if (!details) return null;
    if (admittedReceipt) return { ...input.failure, details };
    const schema = DeploymentActionInputSchemasV1[DEPLOYMENT_TARGET_LINK_ACTION_ID_V1];
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    return args.success && 'statelessMove' in args.data && args.data.statelessMove !== undefined
      ? { ...input.failure, details } : null;
  }
  if (isDeploymentActionIdV1(input.request.actionId) && deploymentOperationForRootActionV1(input.request.actionId)) {
    const schema = DeploymentActionInputSchemasV1[input.request.actionId];
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    const settlement = DeploymentReceiptSettlementFailureDetailsV1Schema.safeParse(input.failure.details);
    if (settlement.success) {
      return (admittedReceipt || args.success && 'environmentId' in args.data && settlement.data.environmentId === args.data.environmentId)
        && readDeploymentReceiptFailureCodeV1(settlement.data.state) === input.failure.errorCode
        ? { ...input.failure, details: settlement.data } : null;
    }
    if ((admittedReceipt || args.success) && input.failure.errorCode === 'agent_isolation_unavailable') {
      const sourceAdmission = (storedRead ? createStoredReadSchema(DeploymentSourceAdmissionFailureV1Schema)
        : DeploymentSourceAdmissionFailureV1Schema).safeParse(input.failure.details);
      if (sourceAdmission.success) return { ...input.failure, details: sourceAdmission.data };
    }
    const deploymentDetails = z.union([DeploymentExecutionFailureDetailsV1Schema, DeploymentReviewConflictFailureDetailsV1Schema]);
    const details = (storedRead ? createStoredReadSchema(deploymentDetails) : deploymentDetails).safeParse(input.failure.details);
    if (details.success) {
      if ('failure' in details.data
        ? ![details.data.failure.code, details.data.cleanupFailure?.code].includes(input.failure.errorCode)
        : input.failure.errorCode !== 'deployment_conflict' || input.failure.effectAttempted !== false) return null;
      if (admittedReceipt) return { ...input.failure, details: details.data };
      if (!args.success || !('serverId' in args.data) || !('environmentId' in args.data)
        || details.data.environmentId !== args.data.environmentId
        || 'targetLinkId' in args.data && args.data.targetLinkId !== undefined && details.data.targetLinkId !== args.data.targetLinkId) return null;
      return isSameApprovalHome(input.request, args.data.serverId, details.data.serverId)
        ? { ...input.failure, details: details.data } : null;
    }
  }
  if (isDeploymentDomainChildActionIdV1(input.request.actionId)) {
    const schema = DeploymentActionInputSchemasV1[input.request.actionId];
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    const details = (storedRead ? createStoredReadSchema(DeploymentDomainFailureDetailsV1Schema)
      : DeploymentDomainFailureDetailsV1Schema).safeParse(
        projectDeploymentDomainFailureStorageDetailsV1(input.failure.errorCode, input.failure.details));
    if (details.success) {
      if (admittedReceipt) return { ...input.failure, details: details.data };
      // A DNS preview verify names no Domain yet, so no Domain failure can belong to it.
      if (!args.success || !('domainId' in args.data) || details.data.environmentId !== args.data.environmentId
        || details.data.domainId !== args.data.domainId) return null;
      const operation = 'operation' in details.data ? details.data.operation : undefined;
      if (operation) {
        const origin = input.request.executionOriginV1;
        if (!isSameApprovalHome(input.request, args.data.serverId, operation.serverId)
          || origin.target?.kind === 'machine' && operation.machineId !== origin.target.machineId) return null;
      }
      return { ...input.failure, details: details.data };
    }
  }
  if (isDeploymentActionIdV1(input.request.actionId) && input.failure.errorCode === 'deployment_invalid') {
    const details = (storedRead ? createStoredReadSchema(DeploymentInvalidV1Schema) : DeploymentInvalidV1Schema)
      .safeParse(input.failure.details);
    if (details.success && details.data.diagnostic) return { ...input.failure, details: details.data };
  }
  if (input.failure.errorCode === 'approval_execution_outcome_unknown') {
    const details = ApprovalReplayOutcomeUnknownDetailsSchema.safeParse(input.failure.details);
    return details.success ? { ...input.failure, details: details.data } : null;
  }
  const clientDetails = (storedRead ? createStoredReadSchema(ClientActionFailureDetailsV1Schema)
    : ClientActionFailureDetailsV1Schema).safeParse(input.failure.details);
  if (clientDetails.success) {
    const spec = getActionSpec(input.request.actionId);
    const args = (storedRead ? createStoredReadSchema(spec.inputSchema) : spec.inputSchema).safeParse(input.request.actionArgs);
    if (!admittedReceipt && (!args.success
      || resolveActionExecutionPlacementForInput(spec, args.data, input.request.executionOriginV1.caller, input.request.executionOriginV1.surface) !== 'client')) return null;
    const mayHaveEffect = spec.sideEffectClass !== 'read' && spec.sideEffectClass !== 'none';
    const code = input.failure.errorCode;
    const expected = mayHaveEffect ? code === 'outcome_uncertain'
      : clientDetails.data.reason === 'client_execution_exception' ? code === 'action_failed'
      : clientDetails.data.reason === 'client_account_scope_changed' ? code === 'action_account_scope_changed'
      : code === 'invalid_action_output' || ClientActionRpcFailureCodeV1Schema.safeParse(code).success;
    return expected ? { ...input.failure, details: clientDetails.data } : null;
  }
  if (isProviderActionIdV1(input.request.actionId)) {
    const details = (storedRead ? createStoredReadSchema(ProviderErrorV1Schema) : ProviderErrorV1Schema)
      .safeParse(input.failure.details);
    if (details.success) {
      const schema = PROVIDER_ACTION_INPUT_SCHEMAS_V1[input.request.actionId];
      const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
      if (details.data.code !== input.failure.errorCode) return null;
      if (!admittedReceipt) {
        if (!args.success) return null;
        for (const key of ['connectionId', 'machineId', 'sourceProfileId'] as const) {
          if (details.data[key] !== undefined && (!(key in args.data) || Reflect.get(args.data, key) !== details.data[key])) return null;
        }
      }
      return { ...input.failure, details: details.data };
    }
  }
  if (input.failure.errorCode === 'outcome_unknown') {
    const details = (storedRead ? createStoredReadSchema(AccountActionHttpFailureDetailsV1Schema)
      : AccountActionHttpFailureDetailsV1Schema).safeParse(input.failure.details);
    if (details.success) {
      const spec = getActionSpec(input.request.actionId);
      const args = (storedRead ? createStoredReadSchema(spec.inputSchema) : spec.inputSchema).safeParse(input.request.actionArgs);
      if (!admittedReceipt && (!args.success
        || resolveActionExecutionPlacementForInput(spec, args.data, input.request.executionOriginV1.caller, input.request.executionOriginV1.surface) !== 'account')
        || spec.sideEffectClass === 'read' || spec.sideEffectClass === 'none') return null;
      return { ...input.failure, details: details.data };
    }
  }
  if (input.failure.errorCode === 'approval_stale' || input.failure.errorCode === 'approval_origin_unavailable') {
    const details = (storedRead ? createStoredReadSchema(ApprovalStaleFailureDetailsSchema)
      : ApprovalStaleFailureDetailsSchema).safeParse(input.failure.details);
    if (details.success && input.failure.errorCode === buildApprovalOriginFailure(details.data.reason).errorCode) {
      return { ...input.failure, details: details.data };
    }
  }
  if (input.request.actionId === 'deployments.templates.instantiate'
    || input.request.actionId === 'deployments.environments.create') {
    const details = (storedRead ? createStoredReadSchema(DeploymentTemplateInstantiationPartialV1Schema)
      : DeploymentTemplateInstantiationPartialV1Schema).safeParse(input.failure.details);
    if (details.success) {
      if (details.data.errorCode !== input.failure.errorCode) return null;
      if (admittedReceipt) return { ...input.failure, details: details.data };
      if (input.request.actionId === 'deployments.templates.instantiate') {
        const args = (storedRead ? createStoredReadSchema(DeploymentTemplateInstantiateInputV1Schema)
          : DeploymentTemplateInstantiateInputV1Schema).safeParse(input.request.actionArgs);
        if (!args.success || args.data.mode !== 'apply' || details.data.continuation
          || args.data.environment.kind === 'existing' && details.data.environmentId !== undefined
            && details.data.environmentId !== args.data.environment.environmentId
          || args.data.target.kind === 'existing' && details.data.targetLinkId !== undefined
            && details.data.targetLinkId !== args.data.target.targetLinkId) return null;
      } else {
        const schema = getActionSpec('deployments.environments.create').inputSchema;
        const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
        if (!args.success || args.data.controllerMachineId === null
          || 'mode' in args.data && args.data.mode === 'preview') return null;
        const next = details.data.continuation;
        if (args.data.copyFrom) {
          if (!details.data.environmentId) return null;
          if (details.data.phase === 'bindings') {
            if (!next) return { ...input.failure, details: details.data };
            if (next.actionId === 'deployments.bindings.set') {
              if (next.input.serverId !== args.data.serverId
                || next.input.environmentId !== details.data.environmentId) return null;
            } else if (next.actionId === 'deployments.environments.create') {
              if (next.input.controllerMachineId === null || next.input.serverId !== args.data.serverId
                || next.input.requestKey !== args.data.requestKey || !sameStrictJsonValue(next.input.copyFrom, args.data.copyFrom)) return null;
            } else return null;
          } else {
            const plan = 'copyPlan' in args.data ? args.data.copyPlan?.data : undefined;
            const environmentId = details.data.environmentId;
            const revision = details.data.revision;
            if (!plan?.length || revision === undefined
              || details.data.phase !== 'target' && details.data.phase !== 'environment') return null;
            if (next) {
              if (details.data.phase !== 'target') return null;
              if (next.actionId === 'action.invoke') {
                if (!plan.some(row => sameStrictJsonValue(next.input, { action: row.provision.action,
                  input: { ...row.provision.input, serverId: args.data.serverId, environmentId, expectedRevision: revision } }))) return null;
              } else if (next.actionId === 'deployments.targets.link') {
                const link = next.input;
                if (!plan.some(row => sameStrictJsonValue(link.provider.credentialPrincipal, row.provision.input.credentialPrincipal)
                  && sameStrictJsonValue(link, { serverId: args.data.serverId, environmentId, expectedRevision: revision,
                    requestKey: `${args.data.requestKey}-data-${row.targetLinkId}`, targetId: row.targetId,
                    source: { kind: 'plugin', contribution: row.contribution }, targetKind: row.targetKind,
                    role: 'data', machines: [], provider: link.provider }))) return null;
              } else return null;
            }
          }
        } else if (!('definition' in args.data) || args.data.definition?.from !== 'catalogApp' || next) return null;
      }
      return { ...input.failure, details: details.data };
    }
  }
  if (ManagedMachineActionIdV1Schema.safeParse(input.request.actionId).success) {
    const authored = input.failure.details;
    if (isPluginErrorData(authored) && authored.code === input.failure.errorCode) {
      // The host already publishes this canonical PluginError payload on the immediate Action path.
      const projected = AgentRuntimeJsonValueV1Schema.safeParse(authored);
      return projected.success ? { ...input.failure, details: projected.data } : null;
    }
    const details = (storedRead ? createStoredReadSchema(ManagedNativeFailureDetailsV1Schema)
      : ManagedNativeFailureDetailsV1Schema).safeParse(input.failure.details);
    return details.success ? { ...input.failure, details: details.data } : null;
  }
  if (input.request.actionId === 'machines.reachability.configure') {
    const args = (storedRead ? createStoredReadSchema(MachineReachabilityConfigureInputV1Schema)
      : MachineReachabilityConfigureInputV1Schema).safeParse(input.request.actionArgs);
    if (!admittedReceipt && !args.success) return null;
    const schema = input.failure.errorCode === 'effect_in_progress'
      ? MachineReachabilityBusyFailureDetailsV1Schema : MachineReachabilityConfigureFailureDetailsV1Schema;
    const details = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.failure.details);
    return details.success ? { ...input.failure, details: details.data } : null;
  }
  if (input.failure.errorCode === 'widget_inputs_invalid') {
    const action = WidgetInstanceActionIdV1Schema.safeParse(input.request.actionId);
    if (!action.success) return null;
    const schema = WidgetInstanceActionInputSchemasV1[action.data];
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    const details = (storedRead ? createStoredReadSchema(WidgetBindingResolutionV1Schema)
      : WidgetBindingResolutionV1Schema).safeParse(input.failure.details);
    // A refused admission contains field facts only. Never persist resolved
    // values, or promote an unrelated Action's opaque error bag into history.
    return (admittedReceipt || args.success) && details.success && details.data.status !== 'ready'
      ? { ...input.failure, details: details.data } : null;
  }
  if (input.request.actionId === 'discussion.second_opinion.start') {
    const stopped = readSecondOpinionFailure(input.failure.details);
    if (stopped?.errorCode !== input.failure.errorCode) return null;
    const failureCause = input.failure.failureCause ?? stopped.failureCause;
    return { ...input.failure, details: stopped.details, ...(failureCause === undefined ? {} : { failureCause }) };
  }
  if (input.request.actionId === 'settings.set') {
    if (input.failure.errorCode !== 'account_settings_invalid') return null;
    const schema = SettingsDeclarationActionInputSchemasV1['settings.set'];
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    if (!admittedReceipt && (!args.success || args.data.target || !readAccountSettingDeclarationV1(args.data.anchor))) return null;
    const details = (storedRead ? createStoredReadSchema(AccountSettingsMutationInvalidResultSchema)
      : AccountSettingsMutationInvalidResultSchema).safeParse(input.failure.details);
    return details.success ? { ...input.failure, details: details.data } : null;
  }
  const projectActionId = input.request.actionId;
  if (input.failure.errorCode === PROJECT_ENVIRONMENT_BINDING_UNAVAILABLE
    && (projectActionId === PROJECT_PREPARE_ACTION_ID_V1 || projectActionId === PROJECT_SCRIPT_RUN_ACTION_ID_V1
      || projectActionId === PROJECT_COMPUTE_EXEC_ACTION_ID_V1)) {
    const schema = PROJECT_ACTION_INPUT_SCHEMAS_V1[projectActionId];
    const args = (storedRead ? createStoredReadSchema(schema) : schema).safeParse(input.request.actionArgs);
    const details = ProjectEnvironmentBindingFailureDetailsV1Schema.safeParse(input.failure.details);
    return details.success && (admittedReceipt || args.success && args.data.workspace.serverId === input.request.executionOriginV1.serverId)
      ? { ...input.failure, details: details.data } : null;
  }
  if (projectActionId === 'projects.script.run' || projectActionId === 'projects.compute.exec') {
    const inputSchema = PROJECT_ACTION_INPUT_SCHEMAS_V1[projectActionId];
    const args = (storedRead ? createStoredReadSchema(inputSchema) : inputSchema)
      .safeParse(input.request.actionArgs);
    if (!admittedReceipt && (!args.success || args.data.workspace.serverId !== input.request.executionOriginV1.serverId)) return null;
    const details = (storedRead
      ? createStoredReadSchema(ProjectWorkerNoAcceptanceFailureDetailsV1Schema)
      : ProjectWorkerNoAcceptanceFailureDetailsV1Schema).safeParse(input.failure.details);
    return details.success
      ? readProjectWorkerNoAcceptanceFailureV1({ ...input.failure, details: details.data })
      : null;
  }
  const removal = input.request.actionId === 'secrets.shared.delete'
    ? {
      input: SharedSavedSecretDeleteInputV1Schema,
      failure: SavedSecretResourceActionErrorV1Schema,
      code: 'managed_resources_review_required',
    }
    : input.request.actionId === 'home.accounts.delete'
      ? {
        input: HomeAccountDeleteInputV1Schema,
        ...(input.failure.errorCode === 'account_erasure_deployment_cleanup_required'
          ? { failure: AccountErasureDeploymentActionDetailsV1Schema, code: input.failure.errorCode }
          : { failure: HomeGovernanceErrorV1Schema, code: 'account_erasure_managed_resources_review_required' }),
      }
      : input.request.actionId === ACCOUNT_DELETE_ACTION_ID_V1
        && input.failure.errorCode === 'account_erasure_deployment_cleanup_required'
        ? {
          input: ACCOUNT_LIFECYCLE_ACTION_INPUT_SCHEMAS[ACCOUNT_DELETE_ACTION_ID_V1],
          failure: AccountErasureDeploymentActionDetailsV1Schema,
          code: input.failure.errorCode,
        }
        : null;
  if (removal) {
    if (input.failure.errorCode !== removal.code) return null;
    const args = (storedRead ? createStoredReadSchema(removal.input) : removal.input)
      .safeParse(input.request.actionArgs);
    let domainDetails = input.failure.details;
    if (domainDetails && typeof domainDetails === 'object' && !Array.isArray(domainDetails)
      && Object.hasOwn(domainDetails, 'httpStatus')) {
      // homeDomainActions adds transport metadata beside the strict domain
      // payload. Validate and remove only that field before domain admission.
      const { httpStatus, ...payload } = domainDetails as Record<string, unknown>;
      if (typeof httpStatus !== 'number' || !Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599) return null;
      domainDetails = payload;
    }
    const details = (storedRead ? createStoredReadSchema(removal.failure) : removal.failure)
      .safeParse(domainDetails);
    return (admittedReceipt || args.success) && details.success && details.data.error === removal.code
      ? { ...input.failure, details: details.data.error === 'account_erasure_deployment_cleanup_required' && 'blocker' in details.data
        ? projectAccountErasureDeploymentActionDetailsV1(details.data.blocker) : details.data }
      : null;
  }
  const actionId = SessionBoardActionIdV1Schema.safeParse(input.request.actionId);
  if (!actionId.success) return null;
  const parsed = (storedRead ? parseStoredSessionBoardActionFailureV1 : parseSessionBoardActionPortResultV1)(
    actionId.data,
    input.request.actionArgs,
    input.failure,
    {
      ...(input.request.executionOriginV1.sessionId
        ? { expectedSessionId: input.request.executionOriginV1.sessionId }
        : {}),
      expectedServerId: input.request.executionOriginV1.serverId,
      admittedReceipt,
    },
  );
  return parsed.success && parsed.kind === 'failure' ? parsed.data : null;
}

/**
 * Project one failed execution into durable approval history. Only details
 * accepted by the exact Action family's strict, request-bound parser survive.
 * Arbitrary errors and opaque detail bags remain live-only.
 */
export function projectApprovalExecutionFailureV2(input: Readonly<{
  request: StoredApprovalRequestV2;
  failure: ActionExecuteFailure;
  executedAtMs: number;
  /** Producer evidence, or false from a refusal before dispatch; absence stays unknown. */
  effectAttempted?: boolean;
}>): ApprovalExecutionV2 {
  const strictFailure = isHistoricalPublishApprovalRequestV2(input.request) ? null
    : parseStrictApprovalFailure({ request: input.request, failure: input.failure });
  const failureCause = ActionFailureCauseV1Schema.safeParse(input.failure.failureCause);
  const effectAttempted = input.failure.effectAttempted ?? input.effectAttempted;
  const details = strictFailure?.details;
  const execution = {
    executedAtMs: input.executedAtMs,
    ...(input.failure.requestId === undefined ? {} : { requestId: input.failure.requestId }),
    ...(effectAttempted !== undefined ? { effectAttempted } : {}),
    ok: false,
    errorCode: input.failure.errorCode,
    error: input.failure.error,
    ...(failureCause.success ? { failureCause: failureCause.data } : {}),
    ...(details !== undefined ? { details } : {}),
  };
  if (details === undefined || isHistoricalPublishApprovalRequestV2(input.request)) return execution;
  const inputDigest = input.request.requestInputDigest
    ?? computeActionInputApprovalDigestV1(input.request.actionId, input.request.actionArgs);
  return { ...execution, receiptDetailsDigest: boundApprovalFailureDigest(input.request, inputDigest, execution) };
}

function boundApprovalFailureDigest(
  request: Readonly<{ actionId: string; executionOriginV1: Readonly<{ requestId: string }> }>,
  inputDigest: string, execution: ApprovalExecutionV2,
): string {
  return digestApprovalReceiptValueV1('happier.approval.failure.v1', [
    request.actionId, request.executionOriginV1.requestId, inputDigest,
    execution.errorCode, execution.error, execution.effectAttempted ?? null, execution.details,
  ]);
}

/** The transition owner checks that compact recovery came from the admitted operands. */
export function matchesAdmittedApprovalFailureReceiptV1(request: ApprovalRequestV2, execution: ApprovalExecutionV2): boolean {
  if (!execution.receiptDetailsDigest || execution.ok || !execution.errorCode || !execution.error) return false;
  const failure: ActionExecuteFailure = { ...execution, ok: false, errorCode: execution.errorCode, error: execution.error };
  const canonical = projectApprovalExecutionFailureV2({ request, failure, executedAtMs: execution.executedAtMs });
  return canonical.receiptDetailsDigest === execution.receiptDetailsDigest
    && sameStrictJsonValue(canonical.details, execution.details, { omitUndefinedObjectMembers: true });
}

/** Live plugin callers and retained approval receipts use the same busy reason. */
export function describePluginChangeBusyFailure(pluginId: string, awaitingApproval = false): ActionExecuteFailure {
  return { ok: false, errorCode: 'busy', error: awaitingApproval
    ? `An earlier change to ${pluginId} still waits for approval. Approve or decline it first, in the Inbox or in the terminal that asked, then try again.`
    : `Another plugin change is already in progress for ${pluginId}.` };
}

/**
 * A successfully executed Action may still refuse its domain effect.
 * Interpret only exact family outputs; arbitrary Action data can also have a kind or status.
 * This is a read projection, not a rewrite of the durable execution receipt.
 */
function readDomainExecutionFailure(request: Pick<ApprovalRequest, 'actionId' | 'execution' | 'status'>): ActionExecuteFailure | null {
  const scmFilesFailure = ScmRepositoryFilesActionFailureV1Schema.safeParse({
    actionId: request.actionId, result: request.execution?.result,
  });
  if (scmFilesFailure.success) {
    const details = scmFilesFailure.data.result;
    return { ok: false, errorCode: details.errorCode, error: details.errorCode, details };
  }
  if (request.actionId === SESSION_INPUT_HANDOFF_ACTION_ID_V1) {
    const result = createStoredReadSchema(SessionInputHandoffResultV1Schema).safeParse(request.execution?.result);
    if (result.success && result.data.kind === 'failed') return result.data.failure;
    // A Session that refused the message answers as if the message had been sent directly.
    if (result.success && result.data.kind === 'sendResult' && request.execution) {
      return readDomainExecutionFailure({ status: request.status, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
        execution: { ...request.execution, result: result.data.result } });
    }
  }
  if (request.actionId === 'discussion.second_opinion.start') return readSecondOpinionFailure(request.execution?.result);
  if (request.actionId === 'projects.open') {
    const result = createStoredReadSchema(OpenProjectRefusalV1Schema).safeParse(request.execution?.result);
    return result.success ? projectOpenProjectRefusalV1(result.data) : null;
  }
  if (request.actionId === LOCAL_SERVICE_LAUNCHER_START_ACTION_ID_V1) {
    const result = createStoredReadSchema(DaemonLocalServiceLauncherStartResponseV1Schema).safeParse(request.execution?.result);
    if (!result.success || result.data.status === 'succeeded' || !result.data.reasonCode) return null;
    const { reasonCode, establishmentFailure, failureCause, requirementNames } = result.data;
    return { ok: false, errorCode: reasonCode, error: reasonCode,
      ...(failureCause === undefined ? {} : { failureCause }),
      ...(establishmentFailure !== undefined || requirementNames !== undefined ? { details: {
        ...(establishmentFailure !== undefined ? { establishmentFailure } : {}),
        ...(requirementNames !== undefined ? { requirementNames } : {}),
      } } : {}) };
  }
  if (isFilesystemActionId(request.actionId)) {
    const spec = getActionSpec(request.actionId);
    if (request.status === 'executed' && spec.approvalResultCustody === 'live_only' && spec.projectObservationOutput
      && sameStrictJsonValue(request.execution?.result, spec.projectObservationOutput(undefined))) return null;
    const schema = spec.outputSchema;
    if (!schema) return null;
    const parsed = createStoredReadSchema(schema).safeParse(request.execution?.result);
    if (!parsed.success) {
      return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    }
    const result = parsed.data;
    if (!result || typeof result !== 'object' || !('success' in result) || result.success !== false) return null;
    const errorCode = 'errorCode' in result && typeof result.errorCode === 'string' && result.errorCode.trim()
      ? result.errorCode : 'filesystem_operation_failed';
    const error = 'error' in result && typeof result.error === 'string' && result.error.trim()
      ? result.error : errorCode;
    return { ok: false, errorCode, error };
  }
  const diagnostic = DiagnosticsActionIdSchema.safeParse(request.actionId);
  if (diagnostic.success) {
    const result = createStoredReadSchema(DiagnosticsActionOutputSchemas[diagnostic.data]).safeParse(request.execution?.result);
    return result.success && result.data.status === 'unavailable'
      ? { ok: false, errorCode: 'unavailable', error: 'unavailable', effectAttempted: false } : null;
  }
  const preset = MachinePresetActionIdV1Schema.safeParse(request.actionId);
  const managed = ManagedMachineActionIdV1Schema.safeParse(request.actionId);
  const pluginActionId = isPluginDevLoopActionIdV1(request.actionId) ? request.actionId : null;
  const mutationId = request.actionId === 'machines.worker.policy.set'
    || request.actionId === 'projects.worker.preferences.set'
    || request.actionId === 'projects.worker.preferences.reset'
    || request.actionId === 'projects.service.placement.set'
    ? request.actionId : null;
  const familySchema = preset.success ? MachinePresetActionOutputSchemasV1[preset.data]
    : managed.success ? (managed.data === MANAGED_DELETE_ACTION_ID_V1 ? ManagedDeleteActionResultV1Schema : ManagedMachineActionOutputSchemasV1[managed.data])
      : request.actionId === 'machines.pools.resolve' ? MachinePoolResolveResultV1Schema
        : mutationId ? ProjectWorkerActionOutputSchemasV1[mutationId]
          : request.actionId === 'action.operations.cancel' ? ActionOperationCancelV1ResponseSchema
            : pluginActionId ? getActionSpec(pluginActionId).outputSchema : null;
  // Only failure-shaped receipts need the catalog read. Successful/opaque Action
  // data is not an error merely because it happens to contain a status or kind.
  if (!familySchema && !readTypedDomainFailure(request.execution?.result)) return null;
  const actionId = ActionIdSchema.safeParse(request.actionId);
  const schema = familySchema ?? (actionId.success ? getActionSpec(actionId.data).outputSchema : null);
  if (!schema) return null;
  // Plugin development-loop diagnostics are opaque fields on the loose output;
  // keep them only long enough to select the display primitives below.
  const parsed = (pluginActionId ? schema : createStoredReadSchema(schema))
    .safeParse(request.execution?.result);
  if (!parsed.success) return familySchema
    ? { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' } : null;
  const result: unknown = parsed.data;
  if (pluginActionId && result && typeof result === 'object') {
    if (!('ok' in result) || result.ok !== false) return null;
    if ('outcome' in result && result.outcome === 'reviewRequired') return null;
    // Diagnostics are opaque in the Action's output contract. Read only the
    // producer's first display code/message; never expose its arbitrary bags.
    const publication: unknown = Object.hasOwn(PluginPublicationActionOutputSchemas, request.actionId)
      && 'result' in result ? result.result : null;
    const failure = publication && typeof publication === 'object' ? publication : result;
    const diagnostic: unknown = 'diagnostics' in failure && Array.isArray(failure.diagnostics) ? failure.diagnostics[0] : null;
    // Retained receipts can predate diagnostic projection. Read the existing
    // typed busy fact without rewriting history or exposing arbitrary bags.
    const change: unknown = 'change' in result ? result.change : null;
    if (!diagnostic && change && typeof change === 'object' && 'kind' in change && change.kind === 'busy') {
      const pluginId = PluginIdSchema.safeParse('pluginId' in change ? change.pluginId : undefined);
      if (pluginId.success) return describePluginChangeBusyFailure(pluginId.data, 'awaitingApproval' in change && change.awaitingApproval === true);
    }
    const errorCode = diagnostic && typeof diagnostic === 'object' && 'code' in diagnostic
      && typeof diagnostic.code === 'string' && diagnostic.code.trim()
      ? diagnostic.code
      : publication && typeof publication === 'object' && 'code' in publication
        && typeof publication.code === 'string' && publication.code.trim() ? publication.code
        : publication && typeof publication === 'object' && 'status' in publication
          && typeof publication.status === 'string' ? publication.status : 'plugin_change_failed';
    const error = diagnostic && typeof diagnostic === 'object' && 'message' in diagnostic
      && typeof diagnostic.message === 'string' && diagnostic.message.trim()
      ? diagnostic.message : errorCode;
    return { ok: false, errorCode, error };
  }
  if (mutationId && result && typeof result === 'object' && 'status' in result && typeof result.status === 'string') {
    const errorCode = result.status;
    return errorCode === 'applied' || errorCode === 'satisfied' || errorCode === 'unchanged'
      ? null : { ok: false, errorCode, error: errorCode, details: result };
  }
  if (!familySchema) {
    const failure = readDeclaredDomainFailure(schema, result);
    if (failure?.errorCode === 'session_input_target_unavailable' && request.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
      const admission = createStoredReadSchema(SessionInputAdmissionResultV1Schema).safeParse(result);
      const failureCause = admission.success && admission.data.status === 'rejected' ? admission.data.failureCause : undefined;
      if (failureCause?.errorCode === 'target_unavailable') {
        return { ...failure, error: SESSION_INPUT_TARGET_UNAVAILABLE_MESSAGE, failureCause };
      }
    }
    if (failure && isProviderActionIdV1(request.actionId) && result && typeof result === 'object' && 'error' in result) {
      const error = createStoredReadSchema(ProviderErrorV1Schema).safeParse(result.error);
      if (error.success && error.data.code === failure.errorCode) {
        return { ...failure, ...failProviderActionV1(error.data),
          ...(error.data.failureCause === undefined ? {} : { failureCause: error.data.failureCause }) };
      }
    }
    return failure;
  }
  if (!result || typeof result !== 'object' || !('kind' in result)) return null;
  if (request.actionId === 'action.operations.cancel' && (result.kind === 'unsupported' || result.kind === 'not_found')) {
    return { ok: false, errorCode: result.kind, error: result.kind, details: result };
  }
  const errorCode = result.kind === 'refused' && 'code' in result && typeof result.code === 'string'
    ? result.code
    : result.kind === 'conflict' ? preset.success ? 'conflict' : 'intent_changed'
      : result.kind === 'unavailable' && 'reason' in result && typeof result.reason === 'string'
        ? result.reason : null;
  return errorCode ? { ok: false, errorCode, error: errorCode, details: result } : null;
}

/** Nobody was asked: what was reviewed changed, or a step was refused. The answer itself says what was already shared. */
function readSecondOpinionFailure(value: unknown): ActionExecuteFailure | null {
  const result = createStoredReadSchema(DiscussionSecondOpinionStartResultV1Schema).safeParse(value);
  if (!result.success || result.data.status !== 'preview_changed' && result.data.status !== 'pending') return null;
  if (result.data.status === 'pending') {
    const { errorCode, failure } = result.data;
    const failureCause = failure?.failureCause;
    return { ok: false, errorCode, error: errorCode, details: result.data,
      ...(failureCause === undefined ? {} : { failureCause }) };
  }
  return { ok: false, errorCode: 'preview_changed', details: result.data, effectAttempted: false,
    error: 'Who can read this, or the reviewer, changed after the preview. Nobody was asked. Preview it again, then ask.' };
}

/** A JSON bag accepting failure-looking fields does not declare failure semantics. */
function readDeclaredDomainFailure(schema: z.core.$ZodType, value: unknown): ActionExecuteFailure | null {
  const def = (schema as z.core.$ZodTypes)._zod.def;
  switch (def.type) {
    case 'union':
      for (const option of def.options) {
        const parsed = z.safeParse(createStoredReadSchema(option), value);
        if (!parsed.success) continue;
        const failure = readDeclaredDomainFailure(option, parsed.data);
        if (failure) return failure;
      }
      return null;
    case 'lazy': return readDeclaredDomainFailure((schema as z.core.$ZodLazy)._zod.innerType, value);
    case 'pipe': return readDeclaredDomainFailure(def.out, value);
    case 'optional': case 'nullable': case 'default': case 'prefault': case 'nonoptional': case 'readonly': case 'catch':
      return readDeclaredDomainFailure(def.innerType, value);
    case 'object': {
      // Only finite discriminators describe a domain outcome. Unbounded strings,
      // records, unknown values and transforms remain opaque to this projection.
      const carrier = Object.fromEntries(['ok', 'success', 'status', 'kind', 'outcome'].flatMap(key => {
        const field = def.shape[key];
        return field && (field._zod.def.type === 'literal' || field._zod.def.type === 'enum')
          && value && typeof value === 'object' && key in value
          ? [[key, Reflect.get(value, key)]] : [];
      }));
      return hasDomainFailureDiscriminant(carrier)
        ? readTypedDomainFailure(value) : null;
    }
    default: return null;
  }
}

function hasDomainFailureDiscriminant(result: Readonly<Record<string, unknown>>): boolean {
  return result.ok === false || result.success === false
    || ['failed', 'error', 'denied', 'refused', 'rejected', 'blocked', 'timedOut', 'timed_out',
      'stale', 'policy_denied', 'unsupported', 'unavailable', 'invalid', 'not_supported',
      'conflict', 'collectorDegraded'].includes(String(result.status))
    || ['refused', 'rejected', 'blocked', 'unavailable', 'invalid', 'stale', 'conflict'].includes(String(result.kind))
    || result.outcome === 'failed' || result.outcome === 'error';
}

/** Recognize display primitives; callers expose them only after catalog validation. */
function readTypedDomainFailure(value: unknown): ActionExecuteFailure | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = value as Readonly<Record<string, unknown>>;
  if (!hasDomainFailureDiscriminant(result)) return null;
  const error = result.error && typeof result.error === 'object' && !Array.isArray(result.error)
    ? result.error as Readonly<Record<string, unknown>> : null;
  const reason = result.reason && typeof result.reason === 'object' && !Array.isArray(result.reason)
    ? result.reason as Readonly<Record<string, unknown>> : null;
  const code = [result.errorCode, error?.code, result.code, result.reasonCode, reason?.code,
    typeof result.reason === 'string' ? result.reason : undefined,
    typeof result.error === 'string' ? result.error : undefined]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  if (!code) return null;
  const message = [error?.message, result.error, reason?.message]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  return { ok: false, errorCode: code, error: message ?? code,
    ...(typeof result.effectAttempted === 'boolean' ? { effectAttempted: result.effectAttempted } : {}) };
}

/** Read terminal history without trusting legacy or unvalidated opaque fields. */
export function readApprovalExecutionFailure(
  request: ApprovalRequest | TargetActionApprovalRequestV1 | ApprovalRequestPublicRead,
): ActionExecuteFailure | null {
  const execution = request.execution;
  if (!execution) return null;
  if (execution.ok === true) return 'actionId' in request ? readDomainExecutionFailure(request) : null;
  if (execution.ok !== false) return null;
  const errorCode = typeof execution.errorCode === 'string' && execution.errorCode.trim().length > 0
    ? execution.errorCode
    : 'approval_execution_failed';
  const error = typeof execution.error === 'string' && execution.error.trim().length > 0
    ? execution.error
    : errorCode;
  // Retired Publish history displays its failure without entering the live Action parser.
  if (request.v === 2 && request.actionId === RETIRED_DEPLOYMENT_PUBLISH_ACTION_ID_V1) return { ok: false, errorCode, error };
  // Current contributed approvals use the V2 execution contract despite their
  // V1 request version. Legacy generic V1 annotations remain untrusted.
  const target = request.v !== 2 ? TargetActionApprovalRequestV1Schema.safeParse(request) : null;
  const currentExecution = request.v === 2
    ? request.execution : target?.success ? target.data.execution : undefined;
  if (!currentExecution) return { ok: false, errorCode, error };
  const failureCause = ActionFailureCauseV1Schema.safeParse(currentExecution.failureCause);
  const failure: ActionExecuteFailure = { ok: false, errorCode, error,
    ...(currentExecution.requestId === undefined ? {} : { requestId: currentExecution.requestId }),
    ...(typeof currentExecution.effectAttempted === 'boolean' ? { effectAttempted: currentExecution.effectAttempted } : {}),
    ...(failureCause.success ? { failureCause: failureCause.data } : {}),
  };
  if (request.v !== 2) {
    const recovery = target?.success && projectDatabaseReadAccessCreateApprovalRecoveryV1(
      target.data.qualifiedActionId, errorCode, currentExecution.details);
    if (recovery) return { ...failure, ...recovery };
    const notApplied = readDatabaseChangeNotAppliedV1(currentExecution.details);
    if (notApplied) return { ...failure, details: notApplied };
    const stale = errorCode === 'approval_stale' ? ApprovalStaleFailureDetailsSchema.safeParse(currentExecution.details) : null;
    if (stale?.success) return { ...failure, details: stale.data };
    const startRefusal = readActionFailurePresentationV1(errorCode, currentExecution.details)?.startRefusal;
    return startRefusal ? { ...failure, details: startRefusal } : failure;
  }
  const details = request.execution?.details;
  if (details === undefined) return failure;
  // The compact writer has already consumed and validated the original
  // operands. Stored full-input records continue through the legacy parser.
  if (request.requestInputDigest && request.execution?.receiptDetailsDigest && !request.execution.ok
    && isApprovalRequestV2TerminalStatus(request.status)) {
    try {
      const projected = parseStrictApprovalFailure({ request, failure: { ...failure, details } }, true, true);
      if (!projected?.details) return failure;
      const canonical = { ...request.execution, details: projected.details };
      return request.execution.receiptDetailsDigest === boundApprovalFailureDigest(request, request.requestInputDigest, canonical)
        ? projected : failure;
    } catch { return failure; }
  }
  return parseStrictApprovalFailure({
    request,
    failure: { ...failure, details },
  }, true) ?? failure;
}
