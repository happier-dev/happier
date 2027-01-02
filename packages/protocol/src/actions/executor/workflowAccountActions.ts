import { GITLAB_WEBHOOK_SIGNING_UNAVAILABLE } from '../../plugins/contributions/webhooks.js';
import { START_AGENT_UNAVAILABLE_CODE } from '../../sessions/creation/restrictedStartAgentV1.js';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED } from '../../connect/pluginConnectedAccountAuthenticationV2.js';
import { WORKFLOW_RUN_EDIT_ACTION_ID_V1, WORKFLOW_RUN_HANDOVER_ACTION_ID_V1 } from '../actionIds.js';
import { WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1 } from '../actionIds.js';
import { WORKFLOW_SUBJECTS_LIST_ACTION_ID_V1 } from '../actionIds.js';
import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1, WorkflowDefinitionGetRequestV1Schema,
  WorkflowDefinitionUpdateRequestV1Schema, WorkflowRunWaitSnapshotV1Schema, workflowActionAddressesRepositoryV1, type WorkflowRepositoryDefinitionGetResultV1,
  type WorkflowListedRepositoryLocationV1,
  type WorkflowRepositoryDefinitionSummaryV1, type WorkflowRepositoryDefinitionUpdateRequestV1 } from '../../workflows/actionsV1.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import { resolveWorkflowRunStartInputsV1, WorkflowInputErrorV1 } from '../../workflows/workflowStartPreparationV1.js';
import type { ActionExecuteFailure, ActionExecutorContext, ActionExecutorDeps, HostReviewedChildrenPreparationV1, WorkflowActionExecute, WorkflowActionExecuteArgs } from './types.js';
import type { WorkflowActionIdV1, WorkflowIngressContextV1 } from '../../workflows/index.js';
import type { WorkflowTriggerActions } from './workflowTriggerActions.js';
import { AUTOMATION_ASSIGNMENT_REQUIRED, AUTOMATION_ONCE_TIME_IN_PAST, SESSION_TRIGGER_PROJECT_MISMATCH, WORKFLOW_HOME_DISABLED_DETAILS_V1, WORKFLOW_INVOCATION_NOT_RECOVERABLE, readWorkflowOperationProblemCopyV1, WORKFLOW_OPERATION_PROBLEM_COPY_V1, WorkflowActionFailureV1Schema, WorkflowHttpErrorDetailsV1Schema, isWorkflowCheckNowRefusalCodeV1, readActionStartTargetUnavailableDetailsV1, type WorkflowActionFailureV1 } from '../../workflows/workflowProgressV1.js';
import { getActionSpec } from '../actionSpecs.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID, WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID, WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '../workflowTriggerActionIds.js';
import { AutomationSessionLifecycleRegistrationErrorCodeSchema } from '../../automations/automationTriggerDefinition.js';
import { WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1, WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1 } from '../actionIds.js';
import type { WorkflowArtifactRevisionV1 } from '../../workflows/workflowDefinitionV1.js';
import type { LockedArtifactDocumentV1 } from '../../artifacts/artifactCollaborationActionsV1.js';
import { isConfirmedActionWriteRefusal, projectConfirmedActionHttpRefusal, projectConfirmedHomeActionRefusal, readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { AccountRecipientKeyUnavailableError } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { getActionRequiredServerFeatureId } from '../actionRequiredServerFeature.js';
import { resolveWorkflowActionContext } from './callerContext.js';
import { readActionWorkflowInvocationContextV1 } from './workflowSessionScope.js';
import { createActionExecuteFailureError, isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1, readActionFailureCauseV1,
  projectActionFailureCauseV1, SAVED_CONTENT_AUTHORSHIP_REQUIRED } from '../actionExecutionResult.js';
import { z } from '../../zodRuntimePolicy.js';
import { ActionInputIssueSchema, actionInputValidationFailure, projectActionInputIssues } from './actionInputValidation.js';
import type { ActionAutomationWaitV1, ActionAutomationCancelV1 } from './actionAutomationAdmission.js';

export type WorkflowActionFailureDiagnosticV1 = Readonly<{
  event: 'workflow_action_failure';
  errorCode: 'storage_unavailable' | 'content_unavailable' | 'run_access_denied';
  originalCode: string | null;
  httpStatus: number | null;
  operation: string;
  durationMs: number;
}>;

function workflowInputIssues(issues: ReturnType<typeof projectActionInputIssues>) {
  return issues.map(issue => ({
    code: 'invalid_input' as const, severity: 'error' as const,
    path: issue.path.map(segment => `/${String(segment).replace(/~/g, '~0').replace(/\//g, '~1')}`).join(''),
    message: issue.message ?? issue.code,
  }));
}

/** Project a lost answer only at the write boundary, after any owner recovery. */
export function projectUnconfirmedWorkflowWrite(error: unknown, actionId: WorkflowActionIdV1): unknown {
  if (!isActionOutcomeUnknownErrorCodeV1(readActionErrorCodeV1(error)) || isConfirmedActionWriteRefusal(error)) return error;
  const failure = normalizeWorkflowActionThrownError(error, undefined, false, actionId);
  if (failure.effectAttempted === false || readActionFailureEnvelope(error)?.effectAttempted === false) return error;
  return Object.assign(createActionExecuteFailureError({
    ...failure,
    errorCode: 'workflow_outcome_unresolved',
    error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.workflow_outcome_unresolved.text,
    effectAttempted: true,
  }), { cause: error });
}

/** One closed failure projection for both the family and host preparation. */
export function normalizeWorkflowActionThrownError(error: unknown, diagnostic?: Readonly<{
  operation: string;
  durationMs: number;
  emit: (diagnostic: WorkflowActionFailureDiagnosticV1) => void;
}>, preEffect = false, phase = diagnostic?.operation ?? 'dispatch'): WorkflowActionFailureV1 {
  if (phase === 'workflow.run.start' && error instanceof z.core.$ZodError) {
    return { ok: false, errorCode: 'invalid_input', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.invalid_input.text, details: {
      issues: workflowInputIssues(projectActionInputIssues(error)),
    } };
  }
  const thrown = error !== null && typeof error === 'object' ? error : null;
  // The exact-Home Session reader uses errorCode, not code. Only its semantic
  // not_found/forbidden refusals prove an unavailable execution target;
  // transport, server and unreadable-response failures remain retryable storage failures.
  // Recognize that boundary's shape without importing a UI-owned Error class.
  const sessionSnapshotCode = thrown !== null && 'name' in thrown && thrown.name === 'SessionSnapshotReadError'
    && 'errorCode' in thrown && typeof thrown.errorCode === 'string' ? thrown.errorCode : undefined;
  const sessionSnapshotUnavailable = sessionSnapshotCode === 'not_found' || sessionSnapshotCode === 'forbidden';
  const thrownCode = sessionSnapshotUnavailable ? 'target_unavailable'
    // The reader wraps terminal Account auth separately from scoped Session denial.
    : sessionSnapshotCode === 'unauthorized' ? 'not_authenticated'
    : thrown && 'code' in thrown && typeof thrown.code === 'string' ? thrown.code
    : thrown && 'errorCode' in thrown && typeof thrown.errorCode === 'string' ? thrown.errorCode
    : 'storage_unavailable';
  // An aborted observer cannot prove that an issued write did not commit.
  // Native cancellation is conclusive only during preparation or a read.
  const rawCode = preEffect && (thrownCode === 'ERR_CANCELED'
    || (error !== null && typeof error === 'object' && 'name' in error && error.name === 'AbortError'))
    ? 'cancelled' : thrownCode;
  if (phase === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID) {
    // The CLI HTTP transport keeps the Home's native code in content-free details.
    const wire = rawCode === 'workflow_http_error' && thrown && 'details' in thrown
      ? WorkflowHttpErrorDetailsV1Schema.safeParse(thrown.details) : undefined;
    const refusalCode = wire?.success ? wire.data.code : rawCode;
    if (isWorkflowCheckNowRefusalCodeV1(refusalCode)) {
      const cause = projectActionFailureCauseV1(error, phase, { allowUnknownErrorCode: true });
      if (cause.httpStatus === 409) {
        return { ok: false, errorCode: refusalCode, error: refusalCode, effectAttempted: false,
          failureCause: { ...cause, errorCode: refusalCode } };
      }
    }
  }
  // Older Homes returned only this validation sentence in the error field.
  const assignmentRequired = rawCode === AUTOMATION_ASSIGNMENT_REQUIRED
    || (thrown && 'status' in thrown && thrown.status === 400
      && rawCode === 'An enabled Automation requires at least one enabled execution assignment');
  // The template codec's reasons also drive locked-row listing inside the
  // trigger owner. At the Action boundary they describe unreadable content,
  // not a failure to reach storage.
  // The Session registration owner already decided whether the selected turn can still be used.
  const registrationRefusal = phase === WORKFLOW_TRIGGER_ADD_ACTION_ID || phase === WORKFLOW_TRIGGER_UPDATE_ACTION_ID
    ? AutomationSessionLifecycleRegistrationErrorCodeSchema.safeParse(rawCode) : undefined;
  const sourceTurnReason = registrationRefusal?.success
    && (registrationRefusal.data === 'sourceSessionUnavailable' || registrationRefusal.data.startsWith('sourceTurn'))
    ? registrationRefusal.data : undefined;
  const runNowRefusal = phase === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID ? readActionFailureEnvelope(error) : null;
  const pluginPlacementUnavailable = rawCode === 'plugin_action_execution_placement_unavailable';
  const pluginArtifactUnavailable = rawCode === 'plugin_account_execution_artifact_unavailable';
  const onceTimeInPast = rawCode === AUTOMATION_ONCE_TIME_IN_PAST;
  const scopedPlacementMismatch = rawCode === SESSION_TRIGGER_PROJECT_MISMATCH;
  const code = sourceTurnReason !== undefined ? 'ineligible_state'
    : rawCode === 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE' || pluginPlacementUnavailable ? 'target_unavailable'
    : rawCode === 'action_home_signed_out' ? 'not_authenticated'
    : rawCode === 'invalid_parameters' || assignmentRequired || onceTimeInPast || scopedPlacementMismatch ? 'invalid_input'
    : rawCode === 'automation_disabled' ? 'ineligible_state'
    : rawCode === 'automation_not_found' || rawCode === 'artifact_not_found' || rawCode === 'not_found'
      || rawCode === 'automation_stored_content_unavailable' ? 'content_unavailable'
    : rawCode === 'artifact_access_forbidden' || (rawCode === 'credential_scope_denied' && !runNowRefusal)
      || rawCode === 'discussion_read_denied' ? 'run_access_denied'
    : rawCode === 'version_mismatch' || rawCode === 'automation_template_version_conflict' || rawCode === 'automation_create_conflict'
      || rawCode === 'automation_trigger_revision_conflict' || rawCode === 'event_contribution_not_current' ? 'currentness_conflict'
    // This is Account-wide preparation, before any role is selected. Keep
    // its specific read failure in content details rather than refusing a role.
    : rawCode === 'account_role_overrides_unavailable' ? 'content_unavailable'
    : rawCode === 'session_key_required' || rawCode === 'encryption_material_unavailable'
    || rawCode === 'ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE'
    || rawCode === 'encryption_mode_mismatch' || rawCode === 'invalid_template' || rawCode === 'invalid_action_output'
    ? 'content_unavailable' : rawCode;
  const thrownDetails = thrown && 'details' in thrown ? thrown.details : undefined;
  const actionInputIssues = rawCode === 'invalid_parameters'
    ? z.object({ issues: z.array(ActionInputIssueSchema) }).safeParse(thrownDetails)
    : undefined;
  const details = rawCode === 'feature_disabled' ? WORKFLOW_HOME_DISABLED_DETAILS_V1
    : assignmentRequired ? { code: AUTOMATION_ASSIGNMENT_REQUIRED }
    : onceTimeInPast ? { code: AUTOMATION_ONCE_TIME_IN_PAST }
    : scopedPlacementMismatch ? { code: SESSION_TRIGGER_PROJECT_MISMATCH }
    : rawCode === 'invalid_parameters'
    ? actionInputIssues?.success ? { issues: workflowInputIssues(actionInputIssues.data.issues) } : undefined
    : rawCode === 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE'
    ? { code: 'target_unavailable', reason: 'requester_runtime_unavailable', errorCode: rawCode }
    : pluginPlacementUnavailable ? { code: 'target_unavailable', reason: 'action_unavailable', errorCode: rawCode }
    : sessionSnapshotUnavailable ? { code: 'target_unavailable', reason: 'session_unavailable' }
    : rawCode === 'account_role_overrides_unavailable' ? { reason: rawCode }
    : rawCode === 'event_contribution_not_current' ? { reason: rawCode }
    : error instanceof AccountRecipientKeyUnavailableError && error.reason !== 'update_required' ? { reason: error.reason }
    : rawCode === 'source_unavailable' && thrownDetails !== null && typeof thrownDetails === 'object'
      && 'code' in thrownDetails && thrownDetails.code === 'source_unavailable'
      && 'blockId' in thrownDetails && 'blockTitle' in thrownDetails
    ? { blockId: thrownDetails.blockId, blockTitle: thrownDetails.blockTitle }
    : thrownDetails;
  const sourceCause = thrown && 'failureCause' in thrown && thrown.failureCause !== undefined
    ? readActionFailureCauseV1(thrown.failureCause) : undefined;
  const projectedCause = sourceCause ?? projectActionFailureCauseV1(error, phase, {
    allowUnknownErrorCode: rawCode === 'automation_create_conflict' || rawCode === 'artifact_encryption_material_unavailable'
      || pluginArtifactUnavailable,
  });
  // Codeless failures still identify their class and failing boundary. In
  // particular, an internal schema failure must not lose that cause merely
  // because it has no native code or HTTP response.
  // An operation record keeps the cause but not these details, so the cause names the reason too.
  const targetDetails = code === 'target_unavailable' ? readActionStartTargetUnavailableDetailsV1(details) : undefined;
  const targetReason = sourceCause === undefined ? targetDetails?.reason : undefined;
  const nativeErrorReason = sourceTurnReason ?? targetReason;
  const causeFields = { failureCause: nativeErrorReason === undefined ? projectedCause : {
    phase: projectedCause.phase,
    errorClass: projectedCause.errorClass,
    errorCode: projectedCause.errorCode,
    httpStatus: projectedCause.httpStatus,
    nativeErrorReason,
  } };
  const envelope = {
    ok: false,
    ...(thrown && 'effectAttempted' in thrown && typeof thrown.effectAttempted === 'boolean'
      ? { effectAttempted: thrown.effectAttempted } : {}),
    errorCode: code,
    error: error instanceof Error ? error.message : code,
    ...causeFields,
    ...(thrown && 'workflowScheduleRecovery' in thrown ? { workflowScheduleRecovery: thrown.workflowScheduleRecovery } : {}),
    ...(runNowRefusal?.requestId === undefined ? {} : { requestId: runNowRefusal.requestId }),
  };
  // The plugin failure envelope already carries this refusal's code, recovery and effect evidence.
  const failure = WorkflowActionFailureV1Schema.safeParse({
    ...envelope,
    ...(details !== undefined && !pluginArtifactUnavailable ? { details: targetDetails ?? details } : code === 'target_unavailable'
      ? { details: { code: 'target_unavailable', reason: 'selection_unavailable' } } : {}),
  });
  // Keep the typed HTTP refusal when the Workflow variant does not declare the transport details.
  const httpStatus = runNowRefusal !== null ? projectedCause.httpStatus : null;
  const parsed = !failure.success && httpStatus !== null && httpStatus >= 400 && httpStatus < 500
    ? WorkflowActionFailureV1Schema.safeParse(envelope) : failure;
  const result: WorkflowActionFailureV1 = parsed.success
    ? httpStatus === null ? parsed.data : projectConfirmedHomeActionRefusal(parsed.data, httpStatus)
    : { ok: false, errorCode: 'storage_unavailable', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.storage_unavailable.text,
      failureCause: sourceCause ?? projectActionFailureCauseV1(error, phase, { allowUnknownErrorCode: true }) };
  if (result.errorCode === START_AGENT_UNAVAILABLE_CODE || result.errorCode === GITLAB_WEBHOOK_SIGNING_UNAVAILABLE
    || isWorkflowCheckNowRefusalCodeV1(result.errorCode)
    || result.errorCode === 'needs_new_start' || result.errorCode === 'unsupported_change' || result.errorCode === 'stale_revision') return result;
  if (result.errorCode === 'server_unreachable' || result.errorCode === 'client_required' || result.errorCode === 'e2ee_machine_required'
    || result.errorCode === SAVED_CONTENT_AUTHORSHIP_REQUIRED || result.errorCode === CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED
    || result.errorCode === 'saved_secret_unavailable' || result.errorCode === 'artifact_encryption_material_unavailable'
    || result.errorCode === 'plugin_account_execution_artifact_unavailable' || result.errorCode === 'session_data_key_unavailable'
    || result.errorCode === 'permission_denied' || result.errorCode === 'resume_failed'
    || result.errorCode === 'review_not_found') return result;
  if (result.errorCode === 'action_forbidden' || result.errorCode === 'credential_scope_denied') {
    return result.errorCode === 'credential_scope_denied' && result.error !== result.errorCode ? result
      : { ...result, error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.access_denied.text };
  }
  if (result.errorCode === WORKFLOW_INVOCATION_NOT_RECOVERABLE) {
    return { ...result, error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.ineligible_state.text };
  }
  if (result.errorCode === 'github_webhook_home_unreachable' || result.error === result.errorCode || result.error === rawCode
    || (result.errorCode === 'invalid_input'
      && (result.details?.code === AUTOMATION_ASSIGNMENT_REQUIRED || result.details?.code === AUTOMATION_ONCE_TIME_IN_PAST))) {
    result.error = result.errorCode === 'cancelled' ? 'The Workflow request was cancelled.'
      : readWorkflowOperationProblemCopyV1(result.errorCode, 'details' in result ? result.details : undefined).text;
  }
  if ((result.errorCode === 'storage_unavailable' || result.errorCode === 'run_access_denied'
    || (rawCode === 'account_role_overrides_unavailable' && result.errorCode === 'content_unavailable')) && diagnostic) {
    let originalCode: string | null = null;
    let httpStatus: number | null = null;
    let operation = diagnostic.operation;
    let durationMs = diagnostic.durationMs;
    const seen = new Set<object>();
    for (let cause = error; cause && typeof cause === 'object' && !seen.has(cause);) {
      seen.add(cause);
      if ('code' in cause && typeof cause.code === 'string' && /^[A-Za-z0-9_.:-]+$/.test(cause.code)) originalCode = cause.code;
      if ('response' in cause && cause.response && typeof cause.response === 'object'
        && 'status' in cause.response && typeof cause.response.status === 'number'
        && Number.isInteger(cause.response.status) && cause.response.status >= 100 && cause.response.status <= 599) {
        httpStatus = cause.response.status;
      }
      if ('workflowStorageOperation' in cause && cause.workflowStorageOperation && typeof cause.workflowStorageOperation === 'object') {
        const storage = cause.workflowStorageOperation;
        if ('operation' in storage && typeof storage.operation === 'string' && /^[a-z._-]+$/.test(storage.operation)
          && 'durationMs' in storage && typeof storage.durationMs === 'number' && Number.isFinite(storage.durationMs) && storage.durationMs >= 0) {
          operation = storage.operation;
          durationMs = storage.durationMs;
        }
      }
      cause = 'cause' in cause ? cause.cause : undefined;
    }
    diagnostic.emit({ event: 'workflow_action_failure', errorCode: result.errorCode, originalCode,
      httpStatus, operation, durationMs });
  }
  return result.errorCode === 'workflow_http_error'
    ? projectConfirmedActionHttpRefusal(result, result.details.status) : result;
}

/** Request validation is not a failure to read private persisted content. */
export function parseWorkflowActionInput<T>(schema: Readonly<{ parse: (input: unknown) => T }>, input: unknown): T {
  try {
    return schema.parse(input);
  } catch (error) {
    if (error instanceof z.core.$ZodError) throw actionInputValidationFailure(error);
    throw error;
  }
}

type DefinitionActions = Readonly<{
  list: (input: ReturnType<typeof WorkflowActionInputSchemasV1['workflow.definition.list']['parse']>, signal?: AbortSignal) => Promise<WorkflowActionResult>;
  get: (input: ReturnType<typeof WorkflowDefinitionGetRequestV1Schema.parse> & Readonly<{ signal?: AbortSignal }>, options?: Readonly<{ includeDestinations?: boolean; displayTeamSaver?: true }>) => Promise<WorkflowActionResult>;
  create: (input: ReturnType<typeof WorkflowActionInputSchemasV1['workflow.definition.create']['parse']>, context?: WorkflowIngressContextV1,
    caller?: WorkflowActionExecuteArgs['context']) => Promise<WorkflowActionResult>;
  update: (input: ReturnType<typeof WorkflowDefinitionUpdateRequestV1Schema.parse>, context?: WorkflowIngressContextV1,
    caller?: WorkflowActionExecuteArgs['context']) => Promise<WorkflowActionResult>;
  edit: (input: ReturnType<typeof WorkflowActionInputSchemasV1['workflow.definition.edit']['parse']>, context?: WorkflowIngressContextV1,
    caller?: WorkflowActionExecuteArgs['context']) => Promise<WorkflowActionResult>;
  delete: (input: ReturnType<typeof WorkflowActionInputSchemasV1['workflow.definition.delete']['parse']> &
    Readonly<{ expectedRevision?: WorkflowArtifactRevisionV1; lockedArtifact?: LockedArtifactDocumentV1 }>,
    caller?: WorkflowActionExecuteArgs['context']) => Promise<WorkflowActionResult>;
  importDocument: (input: ReturnType<typeof WorkflowActionInputSchemasV1['workflow.definition.import']['parse']>, context?: WorkflowIngressContextV1) => Promise<WorkflowActionResult>;
  exportDocument: (input: ReturnType<typeof WorkflowActionInputSchemasV1['workflow.definition.export']['parse']>, context?: WorkflowIngressContextV1, signal?: AbortSignal) => Promise<WorkflowActionResult>;
}>;

type RepositoryDefinitionActions = Readonly<{
  list: (context: WorkflowActionExecuteArgs['context'], ingress?: WorkflowIngressContextV1) => Promise<{
    entries: WorkflowRepositoryDefinitionSummaryV1[]; truncated: boolean; source?: WorkflowListedRepositoryLocationV1;
  }>;
  get: (workflow: string, context: WorkflowActionExecuteArgs['context'],
    ingress?: WorkflowIngressContextV1, commit?: string) => Promise<WorkflowRepositoryDefinitionGetResultV1>;
  update: (input: WorkflowRepositoryDefinitionUpdateRequestV1, context: WorkflowActionExecuteArgs['context'],
    ingress?: WorkflowIngressContextV1) => Promise<WorkflowActionResult>;
}>;

type RunActionId = Extract<WorkflowActionIdV1, `workflow.run.${string}`>;
type RunActionArgs = { [TActionId in RunActionId]: WorkflowActionExecuteArgs<TActionId> }[RunActionId];
type WorkflowActionResult = Awaited<ReturnType<WorkflowActionExecute>>;

function isWorkflowRunActionArgs(args: WorkflowActionExecuteArgs): args is RunActionArgs {
  return args.actionId.startsWith('workflow.run.');
}

export type WorkflowStartApprovalPreparationV1 = (args: WorkflowActionExecuteArgs<'workflow.run.start'>,
  presentationDeps: Pick<ActionExecutorDeps, 'homeDomainAction'>, context?: WorkflowIngressContextV1) => Promise<HostReviewedChildrenPreparationV1 | ActionExecuteFailure>;

export type WorkflowRunActionOwner = Readonly<{
  prepareStartApproval?: WorkflowStartApprovalPreparationV1;
  prepareRunUpdateApproval?: (args: WorkflowActionExecuteArgs<'workflow.run.update'>, context?: WorkflowIngressContextV1)
    => ReturnType<NonNullable<WorkflowActionExecute['prepareRunUpdateApproval']>>;
  checkRetryApproval?: (args: WorkflowActionExecuteArgs<'workflow.run.invocations.retry'>) => Promise<void>;
  waitAutomaticCheck?: ActionAutomationWaitV1;
  cancelAutomaticCheck?: ActionAutomationCancelV1;
  waitCombinedAction?: (args: WorkflowActionExecuteArgs<'workflow.run.wait'>, context?: WorkflowIngressContextV1) => Promise<ReturnType<typeof WorkflowRunWaitSnapshotV1Schema.parse>>;
  execute: (args: RunActionArgs, context?: WorkflowIngressContextV1) => Promise<WorkflowActionResult>;
}>;

type WorkflowTargetValidation = Readonly<{
  targetValidation: 'checked' | 'unavailable';
  targetIssues?: ReadonlyArray<Readonly<{
    code: 'target_unavailable'; path: string; message: string; severity: 'error' | 'warning';
  }>>;
}>;

/**
 * The shared workflow-family adapter for the canonical Action
 * executor. Run semantics remain in the injected origin-neutral Run owner;
 * definition persistence remains in the Account Artifact owner.
 */
export function createWorkflowActionExecutor(deps: Readonly<{
  onFailureDiagnostic?: (diagnostic: WorkflowActionFailureDiagnosticV1) => void;
  isWorkflowFeatureEnabled: () => Promise<boolean> | boolean;
  definitions: DefinitionActions;
  repositoryDefinitions?: RepositoryDefinitionActions;
  triggers?: WorkflowTriggerActions;
  runs: WorkflowRunActionOwner;
  resolveIngressContext?: (args: WorkflowActionExecuteArgs) => Promise<WorkflowIngressContextV1 | undefined>;
  resolveTargetValidation?: (args: WorkflowActionExecuteArgs<'workflow.validate'>) => Promise<WorkflowTargetValidation>;
}>): WorkflowActionExecute & Readonly<{
  prepareTriggerMutation: NonNullable<WorkflowActionExecute['prepareTriggerMutation']>;
  checkRetryApproval: NonNullable<WorkflowActionExecute['checkRetryApproval']>;
  prepareRunUpdateApproval: NonNullable<WorkflowActionExecute['prepareRunUpdateApproval']>;
  waitAutomaticCheck?: ActionAutomationWaitV1;
  cancelAutomaticCheck?: ActionAutomationCancelV1;
  waitCombined: (args: WorkflowActionExecuteArgs<'workflow.run.wait'>) => Promise<ReturnType<typeof WorkflowRunWaitSnapshotV1Schema.parse> | WorkflowActionFailureV1>;
  prepareStartApproval: (args: WorkflowActionExecuteArgs<'workflow.run.start'>,
  presentationDeps: Pick<ActionExecutorDeps, 'homeDomainAction'>) => Promise<HostReviewedChildrenPreparationV1 | ActionExecuteFailure> }> {
  const resolvePreparation = async (rawArgs: WorkflowActionExecuteArgs, readIngress = true) => {
      const resolved = resolveWorkflowActionContext(rawArgs.context);
      if (!resolved.ok) throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
      rawArgs = { ...rawArgs, context: resolved.context };
      // A failed observation reaches the shared failure classifier. It grants
      // no availability, but is distinct from a settled disabled decision.
      const featureEnabled = (rawArgs.actionId === WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1 && rawArgs.admittedArtifactDeleteRevision !== undefined)
        || rawArgs.context.workflowTriggerMutationAdmission?.actionId === rawArgs.actionId
        || getActionRequiredServerFeatureId(rawArgs.actionId, rawArgs.context, rawArgs.input) === null
        || await deps.isWorkflowFeatureEnabled();
      if (!featureEnabled) {
        throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
      }

      const actionId = rawArgs.actionId;
      const resolvesIngress = actionId === 'workflow.validate'
        || actionId === 'workflow.definition.list' && workflowActionAddressesRepositoryV1(actionId, rawArgs.input)
        || actionId === 'workflow.definition.get' && 'workflow' in rawArgs.input
        || actionId === 'workflow.run.start'
        || actionId === 'workflow.run.update'
        || actionId === 'workflow.run.resume'
        || actionId === 'workflow.run.invocations.retry'
        || actionId === 'workflow.run.invocations.complete_review'
        || actionId === 'workflow.definition.create'
        || actionId === 'workflow.definition.update'
        || actionId === 'workflow.definition.edit'
        || actionId === 'workflow.definition.import';
      const context = readIngress && resolvesIngress
        ? await deps.resolveIngressContext?.(rawArgs)
        : undefined;
    return { args: rawArgs, context };
  };
  const execute: WorkflowActionExecute = async (rawArgs) => {
    const startedAtMs = Date.now();
    let preparing = true;
    try {
      const prepared = await resolvePreparation(rawArgs);
      rawArgs = prepared.args;
      const context = prepared.context;
      const actionId = rawArgs.actionId;
      preparing = false;
      if (rawArgs.actionId === 'workflow.definition.capture') {
        if (!rawArgs.captureDefinition) return { ok: false, errorCode: 'content_unavailable', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.content_unavailable.text };
        const captured = await rawArgs.captureDefinition(rawArgs.context);
        const failure = readActionFailureEnvelope(captured);
        if (failure) {
          if ('kind' in rawArgs.input) {
            if (rawArgs.input.kind === 'session') return failure;
            // Review capture carries the source owner's refusal through the closed Workflow contract.
            const reviewFailure = WorkflowActionFailureV1Schema.safeParse(failure);
            if (reviewFailure.success) return reviewFailure.data;
          }
          return normalizeWorkflowActionThrownError(failure, undefined, true);
        }
        return WorkflowActionOutputSchemasV1[rawArgs.actionId].parse(captured);
      }
      if (actionId === 'workflow.validate') {
        const input = parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input);
        const definition = 'workflow' in input
          ? (await deps.repositoryDefinitions?.get(input.workflow, rawArgs.context, context))?.document.definition
          : input.definition;
        if (definition === undefined) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        const target = input.target
          ? await deps.resolveTargetValidation?.({ ...rawArgs, actionId, input })
            ?? { targetValidation: 'unavailable' as const }
          : { targetValidation: 'not_requested' as const };
        let validation = validateWorkflowDefinition(definition, {
          forAuthoring: true,
          ...(context ? { context } : {}),
          ...target,
        });
        if (input.inputs !== undefined && validation.normalizedDefinition) {
          try {
            resolveWorkflowRunStartInputsV1(validation.normalizedDefinition, input.inputs);
          } catch (error) {
            if (!(error instanceof WorkflowInputErrorV1)) throw error;
            validation = { ...validation, valid: false, issues: [...validation.issues, ...error.issues] };
          }
        }
        return WorkflowActionOutputSchemasV1[actionId].parse(validation);
      }
      if (actionId === 'workflow.definition.list') {
        const input = parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input);
        if (!workflowActionAddressesRepositoryV1(actionId, input) || input.cursor) return await deps.definitions.list(input, rawArgs.context.signal);
        if (!deps.repositoryDefinitions) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        const library = input.repositoryOnly ? { definitions: [] } : await deps.definitions.list(input, rawArgs.context.signal);
        if (readActionFailureEnvelope(library)) return library;
        const catalog = await deps.repositoryDefinitions.list(rawArgs.context, context);
        return WorkflowActionOutputSchemasV1[actionId].parse({
          ...WorkflowActionOutputSchemasV1[actionId].parse(library),
          repoWorkflows: catalog.entries, ...(catalog.truncated ? { repoWorkflowsTruncated: true } : {}),
          ...(catalog.source ? { repoSource: catalog.source } : {}),
        });
      }
      if (actionId === 'workflow.definition.get') {
        const input = parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input);
        if ('definitionId' in input) return await deps.definitions.get(input, { displayTeamSaver: true });
        if (!deps.repositoryDefinitions) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        return await deps.repositoryDefinitions.get(input.workflow, rawArgs.context, context, input.commit);
      }
      if (actionId === 'workflow.definition.import') {
        return await deps.definitions.importDocument(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input), context);
      }
      if (actionId === 'workflow.definition.export') {
        return await deps.definitions.exportDocument(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input), context, rawArgs.context.signal);
      }
      if (actionId === 'workflow.definition.create') {
        return await deps.definitions.create(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input), context, rawArgs.context);
      }
      if (actionId === 'workflow.definition.update') {
        const input = parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input);
        if ('definitionId' in input) return await deps.definitions.update(input, context, rawArgs.context);
        if (!deps.repositoryDefinitions) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
        return await deps.repositoryDefinitions.update(input, rawArgs.context, context);
      }
      if (actionId === 'workflow.definition.edit') {
        return await deps.definitions.edit(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input), context, rawArgs.context);
      }
      if (actionId === WORKFLOW_DEFINITION_DELETE_ACTION_ID_V1) {
        const input = parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input);
        return await deps.definitions.delete({ ...input, expectedRevision: rawArgs.admittedArtifactDeleteRevision,
          lockedArtifact: rawArgs.lockedArtifact }, rawArgs.context);
      }
      if (actionId === WORKFLOW_SUBJECTS_LIST_ACTION_ID_V1) {
        return deps.triggers ? await deps.triggers.listSubjects(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input))
          : { ok: false, errorCode: 'content_unavailable', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.content_unavailable.text };
      }
      if (actionId === 'workflow.trigger.list') {
        return deps.triggers ? await deps.triggers.list(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input), rawArgs.context,
          rawArgs.triggerSetsOnly ? { triggerSetsOnly: rawArgs.triggerSetsOnly } : undefined)
          : { ok: false, errorCode: 'content_unavailable', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.content_unavailable.text };
      }
      if (actionId === 'workflow.trigger.run_now') {
        return deps.triggers ? await deps.triggers.runNow(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input), rawArgs.context)
          : { ok: false, errorCode: 'content_unavailable', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.content_unavailable.text };
      }
      if (actionId === 'workflow.trigger.add') {
        return deps.triggers ? await deps.triggers.add(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input), rawArgs.context,
          () => readActionWorkflowInvocationContextV1(actionId, rawArgs.context, { workflowAction: execute }))
          : { ok: false, errorCode: 'content_unavailable', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.content_unavailable.text };
      }
      if (actionId === 'workflow.trigger.update') {
        return deps.triggers ? await deps.triggers.update(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input), rawArgs.context)
          : { ok: false, errorCode: 'content_unavailable', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.content_unavailable.text };
      }
      if (actionId === 'workflow.trigger.remove') {
        return deps.triggers ? await deps.triggers.remove(parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input), rawArgs.context)
          : { ok: false, errorCode: 'content_unavailable', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.content_unavailable.text };
      }
      if (actionId === WORKFLOW_ACTIVITY_LIST_ACTION_ID_V1) {
        const input = parseWorkflowActionInput(WorkflowActionInputSchemasV1[actionId], rawArgs.input);
        const { includeRunDisplay, ...selection } = input;
        const retained = await deps.runs.execute({ actionId: 'workflow.run.list',
          input: { ...selection, projection: includeRunDisplay ? 'activity' : 'membership' }, context: rawArgs.context,
          ...(rawArgs.signal ? { signal: rawArgs.signal } : {}),
        }, context);
        const failure = readActionFailureEnvelope(retained);
        if (failure) return normalizeWorkflowActionThrownError(failure, undefined, true, actionId);
        // The Run owner validates this literal Action's output; its family interface returns a union.
        const listed = retained as ReturnType<(typeof WorkflowActionOutputSchemasV1)['workflow.run.list']['parse']>;
        return { retained: listed, live: { kind: 'unavailable', reason: 'ui_local_only' } };
      }
      if (!isWorkflowRunActionArgs(rawArgs)) {
        return { ok: false, errorCode: 'content_unavailable', error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.content_unavailable.text };
      }
      switch (rawArgs.actionId) {
        case WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1:
        case WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1:
        case 'workflow.run.start':
        case 'workflow.run.list':
        case 'workflow.run.summaries':
        case 'workflow.run.get':
        case 'workflow.run.read_state.set':
        case 'workflow.run.wait':
        case WORKFLOW_RUN_EDIT_ACTION_ID_V1:
        case 'workflow.run.pause':
        case 'workflow.run.resume':
        case 'workflow.run.update':
        case 'workflow.run.cancel':
        case WORKFLOW_RUN_HANDOVER_ACTION_ID_V1:
        case 'workflow.run.invocations.list':
        case 'workflow.run.invocations.get':
        case 'workflow.run.invocations.retry':
        case 'workflow.run.invocations.publish_draft':
        case 'workflow.run.invocations.complete_review':
        case 'workflow.run.delete':
          // The indexed schema matches this discriminant; preserve that correlation after parsing.
          return await deps.runs.execute({ ...rawArgs,
            input: parseWorkflowActionInput<RunActionArgs['input']>(WorkflowActionInputSchemasV1[rawArgs.actionId], rawArgs.input),
          } as RunActionArgs, context);
        default:
          rawArgs satisfies never;
          throw new Error('unreachable_workflow_run_action');
      }
    } catch (error) {
      return normalizeWorkflowActionThrownError(error, deps.onFailureDiagnostic ? {
        operation: rawArgs.actionId, durationMs: Date.now() - startedAtMs, emit: deps.onFailureDiagnostic,
      } : undefined, preparing || getActionSpec(rawArgs.actionId).sideEffectClass === 'read', rawArgs.actionId);
    }
  };
  return Object.assign(execute, {
    readStoredDefinition: async (args: Readonly<{ definitionId: string; context: ActionExecutorContext; signal?: AbortSignal }>) => {
      const startedAtMs = Date.now();
      try {
        await resolvePreparation({
          actionId: 'workflow.definition.get',
          input: { definitionId: args.definitionId },
          context: args.context,
          ...(args.signal ? { signal: args.signal } : {}),
        });
        return await deps.definitions.get(
          { definitionId: args.definitionId, ...(args.signal ? { signal: args.signal } : {}) },
          { includeDestinations: false },
        );
      } catch (error) {
        return normalizeWorkflowActionThrownError(error, deps.onFailureDiagnostic ? {
          operation: 'workflow.definition.get', durationMs: Date.now() - startedAtMs, emit: deps.onFailureDiagnostic,
        } : undefined, true, 'workflow.definition.get');
      }
    },
    prepareRunUpdateApproval: async (args: WorkflowActionExecuteArgs<'workflow.run.update'>) => {
      try {
        const prepared = await resolvePreparation(args);
        if (!deps.runs.prepareRunUpdateApproval) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
        return await deps.runs.prepareRunUpdateApproval({ ...args, context: prepared.args.context }, prepared.context);
      } catch (error) {
        return normalizeWorkflowActionThrownError(error, undefined, true, args.actionId);
      }
    },
    checkRetryApproval: async (args: WorkflowActionExecuteArgs<'workflow.run.invocations.retry'>) => {
      try {
        const prepared = await resolvePreparation(args, false);
        if (!deps.runs.checkRetryApproval) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
        await deps.runs.checkRetryApproval({ ...args, context: prepared.args.context });
      } catch (error) {
        return normalizeWorkflowActionThrownError(error, undefined, true, args.actionId);
      }
    },
    prepareTriggerMutation: async (args: WorkflowActionExecuteArgs<import('../workflowTriggerActionIds.js').WorkflowTriggerMutationActionId>) => {
      try {
        const prepared = await resolvePreparation(args);
        if (!deps.triggers) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
        return await deps.triggers.prepareMutation({ ...args, context: prepared.args.context });
      } catch (error) {
        return normalizeWorkflowActionThrownError(error, undefined, true, args.actionId);
      }
    },
    ...(deps.runs.waitAutomaticCheck ? { waitAutomaticCheck: deps.runs.waitAutomaticCheck } : {}),
    ...(deps.runs.cancelAutomaticCheck ? { cancelAutomaticCheck: deps.runs.cancelAutomaticCheck } : {}),
    waitCombined: async (args: WorkflowActionExecuteArgs<'workflow.run.wait'>) => {
    const startedAtMs = Date.now();
    try {
      const prepared = await resolvePreparation(args);
      if (!deps.runs.waitCombinedAction) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
      return await deps.runs.waitCombinedAction({ ...args, context: prepared.args.context,
        input: parseWorkflowActionInput(WorkflowActionInputSchemasV1['workflow.run.wait'], args.input) }, prepared.context);
    } catch (error) {
      return normalizeWorkflowActionThrownError(error, deps.onFailureDiagnostic ? {
        operation: args.actionId, durationMs: Date.now() - startedAtMs, emit: deps.onFailureDiagnostic,
      } : undefined, true, args.actionId);
    }
  }, prepareStartApproval: async (args: WorkflowActionExecuteArgs<'workflow.run.start'>,
    presentationDeps: Pick<ActionExecutorDeps, 'homeDomainAction'>) => {
    const startedAtMs = Date.now();
    try {
      const prepared = await resolvePreparation(args);
      if (!deps.runs.prepareStartApproval) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
      const result = await deps.runs.prepareStartApproval({ ...args, context: prepared.args.context }, presentationDeps, prepared.context);
      if ('ok' in result) return result;
      const executeAdmittedAction = result.executeAdmittedAction;
      return { ...result, ...(executeAdmittedAction ? { executeAdmittedAction: (async request => {
        const executionStartedAtMs = Date.now();
        try { return await executeAdmittedAction(request); }
        catch (error) {
          return normalizeWorkflowActionThrownError(error, deps.onFailureDiagnostic ? {
            operation: args.actionId, durationMs: Date.now() - executionStartedAtMs, emit: deps.onFailureDiagnostic,
          } : undefined, false, args.actionId);
        }
      }) satisfies HostReviewedChildrenPreparationV1['executeAdmittedAction'] } : {}) };
    } catch (error) {
      return normalizeWorkflowActionThrownError(error, deps.onFailureDiagnostic ? {
        operation: args.actionId, durationMs: Date.now() - startedAtMs, emit: deps.onFailureDiagnostic,
      } : undefined, true, args.actionId);
    }
  } });
}
