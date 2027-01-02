import { ACTION_ID_FAMILIES_V1, COMPUTER_INPUT_ACTION_ID, EXECUTION_RUN_START_ACTION_ID_V1, isScmActionIdV1, LOCAL_SERVICE_START_ACTION_ID_V1, REVIEW_APPLY_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '../actions/actionIds.js';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1, TRIAGE_TASKS_TRANSITION_ACTION_REF_V1 } from '../actions/internalTaskActionIdsV1.js';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '../actions/actionIdsBrowser.js';
import { BrowserAutomationActionResultV1Schema } from '../browser/automation/v1.js';
import { ComputerActionResultV1Schema } from '../computer/v1.js';
import { projectReturnedDatabaseFailureV1 } from '../actions/databaseActionMetadata.js';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { ReviewStartTerminalValueV1Schema } from '../actions/specs/executionRunCompletion.js';
import { ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema } from '../execution/runs/responseSchemas.js';
import { InternalTaskReadOutputSchema } from '../actions/internalTaskActions.js';
import { INTERNAL_TASK_READ_ACTION_ID_V1 } from '../actions/internalTaskActionIdsV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { DaemonLocalServiceLauncherStartResponseV1Schema } from '../local/services/launcher/v1.js';
import { SCM_OPERATION_ERROR_CODES } from '../scm/operationError.js';
import { ScmRepositoryFilesActionFailureV1Schema } from '../scm/repositoryFilesPullRequest.js';
import {
  ReviewCommentPublicationPlanV1Schema,
  ReviewCommentPublicationResultV1Schema,
  readReviewCommentPublicationRejectionV1,
} from '../reviews/comments/actions.js';

export const PAID_AUTOMATIC_WORK_REQUIRES_PERSON = 'paid_automatic_work_requires_person';
import {
  ActionFailureCauseV1Schema,
  isActionOutcomeUnknownErrorCodeV1,
  type ActionFailureCauseV1,
} from '../actions/actionExecutionResult.js';
import { deriveWorkflowSessionInputLocalIdV2, SessionMessageSendResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { readSpawnSessionRefusalCode } from '../sessions/spawnSession.js';
import { SessionInputAdmissionRejectionCodeV1Schema } from '../sessions/messages/sessionInputAdmissionRejectionV1.js';
import { GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1 } from './workflowEffectActionIdsV1.js';
import { readWorkflowActionInvocationEffect, readWorkflowPaidWorkAction } from './workflowPaidWorkActionV1.js';
import { WORKFLOW_BROWSER_CHECK_NOT_MET } from './workflowOperationErrorCodeV1.js';
import type { WorkflowProgressEnvelopeV1 } from './workflowProgressV1.js';
import type { WorkflowDefinitionV1 } from './workflowV1.js';

export type WorkflowActionOutputRefusalV1 = Readonly<{
  code: string;
  failureCause?: ActionFailureCauseV1;
  lifecycle?: 'outcome_uncertain' | 'cancelled';
  message?: string;
  writtenPaths?: readonly string[];
}>;

/** Every code host's review publication carries the shared plan and returns the shared result; their own schemas identify them. */
function readReviewPublicationRefusal(output: Readonly<Record<string, unknown>>, input: unknown): WorkflowActionOutputRefusalV1 | null {
  if (output.kind === 'rejected' && typeof output.reason === 'string') {
    const request = readRecord(input);
    // An `action.invoke` step keeps the Action's own input one level deeper.
    const plan = request.publicationPlan ?? readRecord(request.input).publicationPlan;
    if (!ReviewCommentPublicationPlanV1Schema.safeParse(plan).success) return null;
    const { reason, message } = readReviewCommentPublicationRejectionV1(output.reason);
    const { detail } = readRecord(output.failure);
    return { code: reason, message: typeof detail === 'string' && detail ? detail : message };
  }
  if (output.kind !== 'settled') return null;
  const publication = ReviewCommentPublicationResultV1Schema.safeParse(output.publication);
  if (!publication.success) return null;
  const { entries, verdict } = publication.data;
  const outcomes = [...entries.map(entry => entry.outcome), ...('outcome' in verdict ? [verdict.outcome] : [])];
  // A failure beside a complete publication is only a failed read afterwards.
  if (outcomes.every(outcome => outcome.kind === 'published')) return null;
  const failure = readRecord(output.failure);
  const failed = outcomes.find(outcome => outcome.kind === 'failed');
  const code = typeof failure.code === 'string' && failure.code ? failure.code : failed?.code ?? 'review_publication_unconfirmed';
  const sentence = typeof failure.detail === 'string' && failure.detail ? failure.detail : failed?.message;
  // The publication owner sends no part twice: a repeat confirms or only reads what may have arrived.
  const present = outcomes.some(outcome => outcome.kind === 'published')
    ? 'Part of this review is already published. Retry sends nothing twice.'
    : outcomes.some(outcome => outcome.kind === 'uncertain')
      ? 'Some of this review may already be published. Retry sends nothing twice.' : undefined;
  const message = [sentence, present].filter(Boolean).join(' ');
  return { code, ...(message ? { message } : {}) };
}

/** A restore stays recorded as done whatever its data check says, because the way back reads it. A step that asked for the check did not get it. */
function readUncheckedRestoreRefusal(output: Readonly<Record<string, unknown>>, input: unknown): WorkflowActionOutputRefusalV1 | null {
  if (readRecord(input).dataCheck === undefined || output.kind === 'prepared') return null;
  const evidence = readRecord(output.evidence);
  if (output.kind === 'restored') {
    const check = readRecord(evidence.dataCheck);
    return check.ok === false && typeof check.code === 'string'
      ? { code: check.code, ...(typeof check.reason === 'string' ? { message: check.reason } : {}) } : null;
  }
  const failureCause = ActionFailureCauseV1Schema.safeParse(evidence.failureCause);
  return { code: typeof evidence.code === 'string' ? evidence.code : String(output.kind),
    ...(failureCause.success ? { failureCause: failureCause.data } : {}) };
}

function readSessionDeliveryRejection(record: Readonly<Record<string, unknown>>): WorkflowActionOutputRefusalV1 | null {
  if (record.status !== 'rejected') return null;
  const code = SessionInputAdmissionRejectionCodeV1Schema.safeParse(
    record.code,
  );
  if (!code.success) return null;
  const failureCause =
    record.failureCause === undefined
      ? undefined
      : ActionFailureCauseV1Schema.safeParse(record.failureCause);
  return {
    code: code.data,
    ...(failureCause?.success ? { failureCause: failureCause.data } : {}),
  };
}

function readTriageEntryDeliveryRejection(result: Readonly<Record<string, unknown>>): WorkflowActionOutputRefusalV1 | null {
  if (result.delivery !== 'rejected') return null;
  const receipt = readSessionDeliveryRejection(readRecord(result.deliveryResult));
  if (receipt) return receipt;

  const failure = readRecord(result.deliveryFailure);
  const codes = readRecord(failure.diagnostic).codes;
  const code: unknown = Array.isArray(codes) ? codes[0] : undefined;
  if (typeof code !== 'string' || !code) return null;
  const failureCause = ActionFailureCauseV1Schema.safeParse(failure.failureCause);
  return { code, ...(failureCause.success ? { failureCause: failureCause.data } : {}) };
}

type WorkflowActionExecution = Extract<NonNullable<WorkflowProgressEnvelopeV1['execution']>, { kind: 'action' }>;

export function readWorkflowDirectMessageSession(execution: WorkflowActionExecution): string | undefined {
  const { sessionId, reply, recipient, kind } = execution.input;
  if (execution.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && typeof sessionId === 'string' && sessionId
    && (reply === undefined || reply === 'none')
    && (recipient === undefined || readRecord(recipient).kind === 'session')
    && (kind === undefined || kind === 'userText')) return sessionId;
  return undefined;
}

/** A start refusal still owns the original message admitted to Pending. */
export function readWorkflowRetainedRefusedMessage(progress: Pick<WorkflowProgressEnvelopeV1, 'execution' | 'result'>,
  runId: string, invocationRecordId: string,
): Readonly<{ sessionId: string; localId: string; execution: WorkflowActionExecution }> | undefined {
  const { execution } = progress;
  if (execution?.kind !== 'action') return undefined;
  const sessionId = readWorkflowDirectMessageSession(execution);
  if (!sessionId) return undefined;
  const refusal = SessionMessageSendResultV1Schema.safeParse(progress.result).data;
  const receipt = SessionMessageSendResultV1Schema.safeParse(execution.output).data;
  if (refusal?.status !== 'failed' || refusal.code !== 'resume_failed' || refusal.localId !== refusal.admissionResult.localId) return undefined;
  const { localId } = refusal;
  // A retry can already carry the original receipt. A first attempt can return
  // a refusal inline, without an observation checkpoint.
  if (!((receipt?.status === 'accepted' || receipt?.status === 'alreadyAccepted') && receipt.localId === localId)
    && localId !== deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId })) return undefined;
  return { sessionId, localId, execution: { ...execution, output: refusal.admissionResult } };
}

export function isWorkflowExecutionRunStartAndWaitV1(actionId: string, input: unknown): boolean {
  return actionId === EXECUTION_RUN_START_ACTION_ID_V1 && readRecord(input).waitForCompletion === true;
}

/**
 * A validated Action output carrying its owner's refusal or unknown outcome.
 * Agents and plugins keep reading it as data. A Workflow step settles with
 * the owner's code, cause and outcome.
 */
export function readWorkflowActionOutputRefusalV1(
  actionId: string,
  output: unknown,
  input?: unknown,
  purpose?: WorkflowDefinitionV1['purpose'],
): WorkflowActionOutputRefusalV1 | null {
  if (!output || typeof output !== 'object') return null;
  if (actionId === INTERNAL_TASK_READ_ACTION_ID_V1 && readRecord(input).start !== undefined) {
    const result = InternalTaskReadOutputSchema.safeParse(output);
    if (result.success) {
      if ('reason' in result.data) return { code: result.data.reason };
      if (result.data.status === 'unavailable') return { code: 'task_unavailable' };
    }
  }
  if (actionId === LOCAL_SERVICE_START_ACTION_ID_V1) {
    const result = DaemonLocalServiceLauncherStartResponseV1Schema.safeParse(output);
    if (result.success && result.data.reasonCode) {
      return { code: result.data.reasonCode, ...(result.data.failureCause ? { failureCause: result.data.failureCause } : {}) };
    }
  }
  if (ACTION_ID_FAMILIES_V1.browser_automation.some(id => id === actionId)) {
    const result = BrowserAutomationActionResultV1Schema.safeParse(output);
    if (result.success) {
      const { status, errorCode, check } = result.data;
      if (status === 'canceled') return { code: errorCode ?? status, lifecycle: 'cancelled' };
      if (status === 'failed' || status === 'timed_out' || status === 'stale'
        || status === 'policy_denied' || status === 'unsupported') {
        return { code: errorCode ?? status };
      }
      if (status === 'succeeded' && purpose === 'test'
        && actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 && check?.met === false) {
        return { code: WORKFLOW_BROWSER_CHECK_NOT_MET };
      }
    }
  }
  if (actionId === COMPUTER_INPUT_ACTION_ID) {
    const result = ComputerActionResultV1Schema.safeParse(output);
    if (result.success && result.data.status === 'interrupted' && result.data.interruptionCause) {
      return { code: result.data.interruptionCause, lifecycle: 'cancelled' };
    }
  }
  if (isWorkflowExecutionRunStartAndWaitV1(actionId, input)) {
    const observation = ExecutionRunWaitResultSchema.safeParse(readRecord(output).wait);
    if (!observation.success) {
      // An accepted launch can still be reopened when its wait never answered.
      return ExecutionRunStartResponseSchema.safeParse({ ...readRecord(output), wait: undefined }).success
        ? { code: 'execution_run_failed' }
        : { code: 'execution_run_observation_unavailable', lifecycle: 'outcome_uncertain' };
    }
    const wait = observation.data;
    if (!wait.ok) return wait.code === 'execution_run_not_found'
      ? { code: wait.code, lifecycle: 'outcome_uncertain' } : { code: wait.code };
    // A snapshot taken at the observation deadline does not confirm completion.
    if ('disposition' in wait && wait.disposition === 'observation_timeout') return { code: wait.disposition };
    if (wait.status === 'succeeded') return null;
    const run = wait.result.run;
    const turn = wait.status === 'running' ? run.inputTurns?.last : undefined;
    if (wait.status === 'running') {
      if (run.attention) return { code: run.attention.kind };
      if (run.waitingFor) return { code: run.waitingFor };
      if (wait.disposition !== 'snapshot' || run.runClass !== 'long_lived' || run.turnInFlight !== false
        || !turn || turn.state === 'active') return { code: 'execution_run_not_terminal' };
      if (turn.state === 'completed') return null;
    }
    const error = turn?.error ?? run.error;
    const cancelled = wait.status === 'cancelled' || turn?.state === 'cancelled';
    return {
      code: error?.code ?? (cancelled ? 'cancelled' : 'execution_run_failed'),
      ...(cancelled ? { lifecycle: 'cancelled' } as const
        : error && isActionOutcomeUnknownErrorCodeV1(error.code) ? { lifecycle: 'outcome_uncertain' } as const : {}),
      ...(error?.message === undefined ? {} : { message: error.message }),
      ...(error?.failureCause === undefined ? {} : { failureCause: error.failureCause }),
    };
  }
  if (actionId === REVIEW_START_ACTION_ID_V1) {
    const request = readRecord(input);
    // Prepared reviewer leaves carry their receipts into the shared round settlement.
    if (request.scope !== 'repository' || request.reviewRoundSettlement === 'workflow') return null;
    const receipt = ReviewStartTerminalValueV1Schema.safeParse(output);
    if (!receipt.success) return null;
    const reviewers = receipt.data.perEngineOutcome;
    const first = reviewers[0];
    if (!first || reviewers.some(reviewer => reviewer.outcome === 'completed')) return null;
    const cancellation = reviewers.every(reviewer => reviewer.outcome === 'cancelled')
      ? { lifecycle: 'cancelled' } as const : undefined;
    if (first.errorCode && reviewers.every(reviewer => reviewer.errorCode === first.errorCode)) {
      return { code: first.errorCode, ...cancellation,
        ...(reviewers.length === 1 && first.failureCause ? { failureCause: first.failureCause } : {}),
        ...(reviewers.length === 1 && first.error ? { message: first.error } : {}) };
    }
    return { code: cancellation ? 'cancelled' : 'review_output_unavailable', ...cancellation };
  }
  const record = output as Readonly<Record<string, unknown>>;
  const invocation = readWorkflowActionInvocationEffect({ kind: 'action', actionId, input });
  if (record.ok === false && typeof record.code === 'string') {
    if (invocation) {
      const databaseFailure = projectReturnedDatabaseFailureV1(invocation.actionId, invocation.input, record);
      if (databaseFailure) return {
        code: databaseFailure.errorCode, message: databaseFailure.error,
        ...(isActionOutcomeUnknownErrorCodeV1(databaseFailure.errorCode) ? { lifecycle: 'outcome_uncertain' } : {}),
      };

      const effect = readWorkflowPaidWorkAction(invocation.actionId, invocation.input);
      if (record.cost === undefined && (effect?.kind === 'view' || effect?.kind === 'view_series')) {
        return { code: record.code, ...(typeof record.reason === 'string' ? { message: record.reason } : {}) };
      }
    }
  }
  const invokedActionId = invocation?.actionId;
  // Triage can return the entry start directly or carry it beside a configured handoff.
  const triageAction = parseQualifiedPluginActionId(invokedActionId);
  if (triageAction?.pluginId === TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.pluginId) {
    if (triageAction.localId === TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.localId) {
      const handoff = readRecord(record.handoff);
      const refusal = handoff.kind === 'sendResult' ? readSessionDeliveryRejection(readRecord(handoff.result)) : null;
      return refusal ?? readTriageEntryDeliveryRejection(readRecord(record.result));
    }
    const refusal = readTriageEntryDeliveryRejection(record);
    if (refusal) return refusal;
  }
  const isTriageTransition = invokedActionId === formatQualifiedPluginActionId(TRIAGE_TASKS_TRANSITION_ACTION_REF_V1);
  if (isTriageTransition && record.kind === 'refused' && typeof record.reason === 'string') {
    const detail = readRecord(readRecord(record.details).failure).detail;
    const message = typeof record.message === 'string' ? record.message : detail;
    return { code: record.reason, ...(typeof message === 'string' ? { message } : {}) };
  }
  if ((record.kind === 'failed' || record.kind === 'uncertain')
    && (isTriageTransition || invokedActionId === GITHUB_CONVERSATION_COMMENT_CREATE_ACTION_ID_V1)) {
    const { code, detail } = readRecord(record.failure);
    const uncertain = record.kind === 'uncertain';
    return {
      code: typeof code === 'string' ? code : uncertain ? 'action_outcome_unknown' : 'action_failed',
      ...(typeof detail === 'string' ? { message: detail } : {}),
      ...(uncertain ? { lifecycle: 'outcome_uncertain' } : {}),
    };
  }
  if (actionId === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1) return readUncheckedRestoreRefusal(record, input);
  // Source control Actions answer a failed push, commit or pull request as data; the step did not do its work.
  if (isScmActionIdV1(actionId)) {
    const scmFilesFailure = ScmRepositoryFilesActionFailureV1Schema.safeParse({ actionId, result: output });
    if (scmFilesFailure.success) {
      const { errorCode, writtenPaths } = scmFilesFailure.data.result;
      return { code: errorCode, ...(writtenPaths === undefined ? {} : { writtenPaths }) };
    }
    if (record.success === false) {
      return { code: typeof record.errorCode === 'string' && record.errorCode ? record.errorCode : SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
        ...(typeof record.error === 'string' && record.error ? { message: record.error } : {}) };
    }
  }
  const publication = readReviewPublicationRefusal(record, input);
  if (publication) return publication;
  // A Fix hands its message to the Session and returns that message's own receipt.
  if (actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1 && actionId !== REVIEW_APPLY_ACTION_ID_V1) return null;
  if (record.status === 'failed' && record.code === 'resume_failed') {
    const receipt = SessionMessageSendResultV1Schema.safeParse(output);
    if (!receipt.success || receipt.data.status !== 'failed' || receipt.data.code !== 'resume_failed') return null;
    const failure = receipt.data;
    const detail = failure.errorDetail;
    const cause = detail?.kind === 'launch_error' ? detail.failureCause?.actionCause : undefined;
    return { code: readSpawnSessionRefusalCode(detail) ?? failure.code, ...(cause ? { failureCause: cause } : {}) };
  }
  return readSessionDeliveryRejection(record);
}
