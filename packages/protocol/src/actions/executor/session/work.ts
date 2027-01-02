import { evaluateApprovalProfileSessionAttentionAutoDecisionV1, type BoundApprovalProfileV1 } from '../../approvalProfiles.js';
import { readSessionAttentionTriggerCause } from '../../actionApprovalPolicy.js';
import { buildAgentRequestSemanticSummary, hasSecretAgentRequestQuestion } from '../../../activity/agentRequestSummary.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { readAgentQuestionAnswerRefusalV1, SessionQuestionDelegationFactsV1Schema } from '../../../sessions/permissions/questionV1.js';
import { normalizeId } from '../inputReading.js';
import { SESSION_TASKS_SET_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, SESSION_WAKE_SCHEDULE_ACTION_ID_V1 } from '../../actionIds.js';
import { WORKFLOW_TRIGGER_REMOVE_ACTION_ID } from '../../workflowTriggerActionIds.js';
import type { SessionGoalSetInputSchema } from '../../specs/session/state.js';
import type { z } from '../../../zodRuntimePolicy.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../../../connect/connectedAccountPurposeIdentity.js';
import { QualifiedConnectedAccountPurposeTeamResourceSelectionV1Schema } from '../../../connect/connectedAccountPurposeBindings.js';
import { resolveServerIdForSession } from '../sessionScope.js';
import { completeActionResult } from '../resultProjection.js';
import { isAgentCaller } from '../callerContext.js';
import { parseAgentPermissionIntentV1Alias } from '../../../runtime/permissionIntentV1.js';
import {
  SessionStatusActionResultV1Schema, SessionStatusPendingRequestSelectorV1Schema,
  type SessionStatusPendingRequestSelectorV1,
} from '../../../sessions/control/contract.js';
import type { AdmittedActionInputById } from '../../actionSpecs.js';
import type { SessionTasksSetInputV1 } from '../../../sessions/work/state/sessionWorkStateV1.js';
import {
  matchesSessionGoalRevisionV1, readPendingSessionGoalPersonConditionIdsV1, readSessionWorkStatePrimaryGoalV1,
  SESSION_GOAL_REVISION_CONFLICT,
} from '../../../sessions/work/state/sessionWorkStatePrimary.js';
import { SessionGoalGetResponseV1Schema } from '../../../sessions/work/state/sessionWorkStateRpc.js';
import { WorkflowTriggerListResultV1Schema } from '../../../workflows/triggers/workflowTriggerActionsV1.js';
import type { CoreInvocation, DispatchFacts, PreparedCoreAdmission } from '../coreInvocation.js';
import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';



type SessionQuestionAnswerInput = AdmittedActionInputById[typeof SESSION_USER_ACTION_ANSWER_ACTION_ID_V1];

function readPresentedQuestionAnswers(
  status: unknown,
  sessionId: string,
  selectedOccurrence: boolean,
): readonly SessionQuestionAnswerInput[] {
  const result = SessionStatusActionResultV1Schema.safeParse(status);
  if (!result.success || !('session' in result.data)) return [];
  const { pendingRequests, triggeringPendingRequest } = result.data;
  const pending = selectedOccurrence ? triggeringPendingRequest
    : pendingRequests?.length === 1 ? pendingRequests[0] : undefined;
  const content = pending?.presentation?.content;
  if (!pending || content?.kind !== 'question' || !content.singleChoiceAnswer) return [];
  const selector = SessionStatusPendingRequestSelectorV1Schema.safeParse({
    requestId: pending.requestId, turnId: pending.turnId, requestCreatedAt: pending.presentation?.requestCreatedAt,
  });
  if (!selector.success || selector.data.requestCreatedAt === undefined) return [];
  const { key, values } = content.singleChoiceAnswer;
  return values.map(value => ({
    sessionId, ...selector.data, answers: [{ question: key, values: [value] }],
  }));
}

export async function dispatchSessionWork(
  inv: Pick<CoreInvocation, 'actionId' | 'data' | 'deps' | 'ctx' | 'parsed'>,
  readApprovalProfile: (deps: Pick<ActionExecutorDeps, 'readApprovalProfile'>, id: string, context: ActionExecutorContext)
    => Promise<BoundApprovalProfileV1 | ActionExecuteFailure>,
  isAnswerActionAvailable: (answers: readonly SessionQuestionAnswerInput[]) => boolean,
): Promise<ActionExecuteResult | null> {
  const { actionId, data, deps, ctx, parsed } = inv;
  const requesterContext = ctx.authority || isAgentCaller(ctx) ? { context: ctx } : {};
  if (actionId === SESSION_WAKE_SCHEDULE_ACTION_ID_V1 || actionId === 'session.wake.list' || actionId === 'session.wake.cancel') {
    const caller = ctx.actionCaller;
    if (caller?.kind !== 'session' || ctx.runtimeRunId) {
      return { ok: false, errorCode: 'not_authenticated', error: 'A current Session caller is required' };
    }
    if (!deps.sessionWakeControl) {
      return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
    }
    const effectivePermissionCeiling = actionId === SESSION_WAKE_SCHEDULE_ACTION_ID_V1 && ctx.callerPermissionMode
      ? parseAgentPermissionIntentV1Alias(ctx.callerPermissionMode) : null;
    return completeActionResult(await deps.sessionWakeControl({ actionId, sessionId: caller.sessionId,
      input: parsed.data as import('../../actionSpecs.js').AdmittedActionInputById[typeof actionId],
      requestId: ctx.actionRequestId ?? undefined, signal: ctx.signal,
      ...(effectivePermissionCeiling ? { effectivePermissionCeiling } : {}),
      ...(ctx.actionRequestAttributionV1 ? { actionRequestAttributionV1: ctx.actionRequestAttributionV1 } : {}) }));
  }


        if (actionId === 'session.status.get') {
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          if (!deps.sessionStatusGet) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.status.get' };
          }
          const live = data.live === true;
          const operation = data.operation === 'credential' || data.operation === 'conversation' ? data.operation : undefined;
          const credentialPurpose = data.credentialPurpose === undefined ? undefined : QualifiedConnectedAccountPurposeV1Schema.parse(data.credentialPurpose);
          const credentialTeamSelection = data.credentialTeamSelection === undefined ? undefined : QualifiedConnectedAccountPurposeTeamResourceSelectionV1Schema.parse(data.credentialTeamSelection);
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          const pendingRequest = data.pendingRequest as SessionStatusPendingRequestSelectorV1 | undefined;
          const res = await deps.sessionStatusGet({ sessionId, live, ...(data.readiness === true ? { readiness: true } : {}), context: ctx,
            ...(pendingRequest ? { pendingRequest } : {}),
            ...(data.includePendingRequestPresentation === true ? { includePendingRequestPresentation: true } : {}),
            ...(data.includeAcceptedWorkspace === true ? { includeAcceptedWorkspace: true } : {}),
            ...(operation ? { operation } : {}), ...(credentialPurpose ? { credentialPurpose } : {}),
            ...(credentialTeamSelection ? { credentialTeamSelection } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}), ...(serverId ? { serverId } : {}) });
          if (!res || typeof res !== 'object' || Array.isArray(res)) return completeActionResult(res);
          const { triggeringQuestion, ...status } = res as Record<string, unknown>;
          if (status.ok !== false && data.includePendingRequestPresentation === true) {
            const answers = readPresentedQuestionAnswers(status, sessionId, pendingRequest?.requestCreatedAt !== undefined);
            status.requestAnswerActionAvailable = answers.length > 0 && isAnswerActionAvailable(answers);
          }
          const evaluateQuestion = data.evaluateTriggeringQuestion === true;
          if (status.ok === false || (!evaluateQuestion && ctx.actionCaller?.kind !== 'workflowRun')) {
            return completeActionResult(status);
          }
          const evidence = readSessionAttentionTriggerCause(ctx)?.evidence;
          if (!status.triggeringPendingRequest || evidence?.sourceSessionId !== sessionId || !evidence.requestKind) {
            return completeActionResult(evaluateQuestion
              ? { ...status, triggeringQuestionDecision: { allowed: false, reason: 'no_triggering_question' } }
              : status);
          }
          const facts = triggeringQuestion === undefined ? undefined : SessionQuestionDelegationFactsV1Schema.parse(triggeringQuestion);
          const request = readRecord(status.triggeringPendingRequest);
          const isSecret = evidence.requestKind === 'user_action' && typeof request.tool === 'string'
            && hasSecretAgentRequestQuestion(buildAgentRequestSemanticSummary({
              kind: evidence.requestKind, toolName: request.tool, toolInput: request.arguments,
            }).questions);
          const question = {
            kind: evidence.requestKind, isSecret,
            ...(facts ? { questionKind: facts.questionKind, questionV1: { lasting: facts.lasting } } : {}),
          };
          if (!evaluateQuestion) {
            const refusal = readAgentQuestionAnswerRefusalV1(question);
            return completeActionResult(refusal
              ? { ...status, triggeringQuestionDecision: { allowed: false, reason: refusal } }
              : status);
          }
          const answerProfileId = ctx.triggeringQuestionApprovalProfileId;
          let profile = ctx.approvalProfile?.profile;
          if (evidence.attentionKind && answerProfileId !== undefined) {
            if (answerProfileId === null) {
              profile = null;
            } else {
              const bound = await readApprovalProfile(deps, answerProfileId, ctx);
              if ('ok' in bound) return bound;
              profile = bound.profile;
            }
          }
          const decision = evidence.attentionKind ? evaluateApprovalProfileSessionAttentionAutoDecisionV1({
            profile, actionId: SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
            attentionKind: evidence.attentionKind, safety: 'safe', projectId: ctx.sessionAttentionProjectId, question,
          }) : { allowed: false, reason: 'no_triggering_question' };
          return completeActionResult({
            ...status,
            triggeringQuestionDecision: decision.allowed && question.questionKind !== undefined
              ? { ...decision, questionKind: question.questionKind }
              : decision,
          });
        }

        if (actionId === 'session.work_state.get') {
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          if (!deps.sessionWorkStateGet) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.work_state.get' };
          }
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          const res = await deps.sessionWorkStateGet({ sessionId, ...(serverId ? { serverId } : {}) });
          return completeActionResult(res);
        }

        if (actionId === 'session.goal.get') {
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          if (!deps.sessionGoalGet) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.goal.get' };
          }
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          const res = await deps.sessionGoalGet({ sessionId, ...(serverId ? { serverId } : {}),
            ...(ctx.authority || isAgentCaller(ctx) ? { context: ctx } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}) });
          const result = completeActionResult(res);
          if (!result.ok) return result;
          const goal = SessionGoalGetResponseV1Schema.safeParse(result.result);
          if (!goal.success) return result;
          return { ...result, result: {
            ...readRecord(result.result),
            pendingPersonConditionIds: readPendingSessionGoalPersonConditionIdsV1(readSessionWorkStatePrimaryGoalV1(goal.data.workState)),
          } };
        }

        if (actionId === 'session.goal.set') {
          const goalMutation = parsed.data as z.infer<typeof SessionGoalSetInputSchema>;
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          if (!deps.sessionGoalSet) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.goal.set' };
          }
          if (goalMutation.expectedContinuation) {
            if (!deps.workflowAction?.prepareTriggerMutation) {
              return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
            }
            const checked = await deps.workflowAction.prepareTriggerMutation({ actionId: WORKFLOW_TRIGGER_REMOVE_ACTION_ID,
              input: goalMutation.expectedContinuation, context: ctx, checkFiringTriggerForSessionId: sessionId });
            if (checked && 'ok' in checked) return checked;
          }
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          const tokenBudget = data.tokenBudget;
          const res = await deps.sessionGoalSet({
            sessionId,
            ...(typeof data.objective === 'string' ? { objective: data.objective } : {}),
            ...(typeof goalMutation.status === 'string' ? { status: goalMutation.status } : {}),
            ...(goalMutation.expectedRevision === undefined ? {} : { expectedRevision: goalMutation.expectedRevision }),
            ...(goalMutation.conditions === undefined ? {} : { conditions: goalMutation.conditions }),
            ...(goalMutation.conditionAnswer === undefined ? {} : { conditionAnswer: goalMutation.conditionAnswer }),
            ...(goalMutation.conditionChangeReason === undefined ? {} : { conditionChangeReason: goalMutation.conditionChangeReason }),
            ...(Object.prototype.hasOwnProperty.call(data, 'tokenBudget') && (typeof tokenBudget === 'number' || tokenBudget === null)
              ? { tokenBudget }
              : {}),
            ...(serverId ? { serverId } : {}),
            ...(typeof data.resumeInactiveWithInitialGoal === 'boolean' ? { resumeInactiveWithInitialGoal: data.resumeInactiveWithInitialGoal } : {}),
            ...(ctx.authority || isAgentCaller(ctx) ? { context: ctx } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
            ...(ctx.actionRequestId ? { actionRequestId: ctx.actionRequestId } : {}),
          });
          return completeActionResult(res);
        }

        if (actionId === SESSION_TASKS_SET_ACTION_ID_V1) {
          if (!deps.sessionTasksSet) {
            return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          }
          return completeActionResult(await deps.sessionTasksSet(parsed.data as SessionTasksSetInputV1,
            ctx.signal ? { signal: ctx.signal } : undefined));
        }

        if (actionId === 'session.goal.clear') {
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          if (!deps.sessionGoalClear || !deps.workflowAction) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.goal.clear' };
          }
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          // The Goal's own Keep going ends with it, as part of this Clear; the caller asks for no trigger change.
          const context: ActionExecutorContext = { ...ctx, ...(serverId ? { serverId } : {}),
            surface: ctx.surface === 'agent' ? 'cli' : ctx.surface, actionCaller: { kind: 'host' } };
          const listed = await deps.workflowAction({ actionId: 'workflow.trigger.list', input: { lifetimeSession: { sessionId } }, context,
            triggerSetsOnly: 'keepGoing', ...(ctx.signal ? { signal: ctx.signal } : {}) });
          const listResult = completeActionResult(listed);
          if (!listResult.ok) return listResult;
          const sets = WorkflowTriggerListResultV1Schema.parse(listed).sets;
          const request = { sessionId, ...(serverId ? { serverId } : {}), ...requesterContext,
            ...(ctx.signal ? { signal: ctx.signal } : {}) };
          const expectedRevision = data.expectedRevision;
          if (typeof expectedRevision === 'string' || expectedRevision === null) {
            if (!deps.sessionGoalGet) {
              return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.goal.get' };
            }
            const current = completeActionResult(await deps.sessionGoalGet(request));
            if (!current.ok) return current;
            const goal = SessionGoalGetResponseV1Schema.safeParse(current.result);
            if (!goal.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
            if (!matchesSessionGoalRevisionV1(goal.data.workState, expectedRevision)) {
              return { ok: false, errorCode: SESSION_GOAL_REVISION_CONFLICT, error: SESSION_GOAL_REVISION_CONFLICT };
            }
          }
          const cleared = completeActionResult(await deps.sessionGoalClear(request));
          if (!cleared.ok) return cleared;
          // Preserve a refused Goal mutation's continuation. A later detach failure is
          // returned honestly; retrying Clear can finish the retained attachment.
          for (const set of sets) {
            for (const trigger of set.triggers) {
              const removed = completeActionResult(await deps.workflowAction({ actionId: 'workflow.trigger.remove',
                input: { automationId: set.automationId, triggerId: trigger.id }, context, ...(ctx.signal ? { signal: ctx.signal } : {}) }));
              if (!removed.ok) return removed;
            }
          }
          return cleared;
        }

        if (actionId === 'session.usageLimit.waitResume.enable') {
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          if (!deps.sessionUsageLimitWaitResumeEnable) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.usageLimit.waitResume.enable' };
          }
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          const issueFingerprint = typeof data.issueFingerprint === 'string'
            ? data.issueFingerprint
            : undefined;
          const resumePromptMode = data.resumePromptMode === 'off'
            ? 'off'
            : data.resumePromptMode === 'standard'
              ? 'standard'
              : data.resumePromptMode === 'custom'
                ? 'custom'
                : undefined;
          const res = await deps.sessionUsageLimitWaitResumeEnable({
            sessionId,
            ...(issueFingerprint ? { issueFingerprint } : {}),
            ...(resumePromptMode ? { resumePromptMode } : {}),
            ...(serverId ? { serverId } : {}),
            ...requesterContext,
          });
          return completeActionResult(res);
        }

        if (actionId === 'session.usageLimit.waitResume.cancel') {
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          if (!deps.sessionUsageLimitWaitResumeCancel) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.usageLimit.waitResume.cancel' };
          }
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          const issueFingerprint = data.issueFingerprint;
          const armedAtMs = typeof data.armedAtMs === 'number' && Number.isFinite(data.armedAtMs)
            ? Math.trunc(data.armedAtMs)
            : undefined;
          const runtimeAuthRecoveryAttemptId = typeof data.runtimeAuthRecoveryAttemptId === 'string'
            ? data.runtimeAuthRecoveryAttemptId.trim()
            : '';
          const res = await deps.sessionUsageLimitWaitResumeCancel({
            sessionId,
            ...(Object.prototype.hasOwnProperty.call(data, 'issueFingerprint')
              && (typeof issueFingerprint === 'string' || issueFingerprint === null)
              ? { issueFingerprint }
              : {}),
            ...(armedAtMs !== undefined ? { armedAtMs } : {}),
            ...(runtimeAuthRecoveryAttemptId.length > 0 ? { runtimeAuthRecoveryAttemptId } : {}),
            ...(serverId ? { serverId } : {}),
            ...requesterContext,
          });
          return completeActionResult(res);
        }

        if (actionId === 'session.usageLimit.checkNow') {
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          const operation =
            data.operation === 'switch_account_now'
              ? 'switch_account_now'
              : 'check_now';
          const resumePromptMode = data.resumePromptMode === 'standard' || data.resumePromptMode === 'off' || data.resumePromptMode === 'custom'
            ? data.resumePromptMode
            : undefined;
          if (operation === 'switch_account_now') {
            if (!deps.sessionUsageLimitSwitchAccountNow) {
              return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.usageLimit.checkNow' };
            }
            const res = await deps.sessionUsageLimitSwitchAccountNow({
              sessionId,
              ...(typeof data.agentId === 'string' && data.agentId.trim().length > 0 ? { agentId: data.agentId.trim() } : {}),
              ...(resumePromptMode ? { resumePromptMode } : {}),
              ...(serverId ? { serverId } : {}),
              ...requesterContext,
            });
            return completeActionResult(res);
          }

          if (!deps.sessionUsageLimitCheckNow) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.usageLimit.checkNow' };
          }
          const res = await deps.sessionUsageLimitCheckNow({
            sessionId,
            ...(typeof data.agentId === 'string' && data.agentId.trim().length > 0 ? { agentId: data.agentId.trim() } : {}),
            ...(resumePromptMode ? { resumePromptMode } : {}),
            ...(serverId ? { serverId } : {}),
            ...requesterContext,
          });
          return completeActionResult(res);
        }

        if (actionId === 'session.usageLimit.consumeResetCredit') {
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          if (!deps.sessionUsageLimitConsumeResetCredit) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.usageLimit.consumeResetCredit' };
          }
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          const resumePromptMode = data.resumePromptMode === 'standard' || data.resumePromptMode === 'off' || data.resumePromptMode === 'custom'
            ? data.resumePromptMode
            : undefined;
          const res = await deps.sessionUsageLimitConsumeResetCredit({
            sessionId,
            ...(typeof data.agentId === 'string' && data.agentId.trim().length > 0 ? { agentId: data.agentId.trim() } : {}),
            ...(typeof data.issueFingerprint === 'string' && data.issueFingerprint.trim().length > 0 ? { issueFingerprint: data.issueFingerprint.trim() } : {}),
            ...(resumePromptMode ? { resumePromptMode } : {}),
            ...(serverId ? { serverId } : {}),
            ...requesterContext,
          });
          return completeActionResult(res);
        }
  return null;
}
