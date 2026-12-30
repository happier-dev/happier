import {
  KEEP_GOING_CHECK_PROMPT, KEEP_GOING_CHECK_STEP_ID, KEEP_GOING_OPINION_PENDING,
  KEEP_GOING_OPINION_PROMPT, KEEP_GOING_OPINION_STEP_ID,
} from '@happier-dev/protocol/workflows/builtins/keepGoing';
import { WorkflowGoalCheckConditionAnswerV1Schema } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { evaluateWorkflowGoalV1, type WorkflowGoalEvaluationInputV1 } from '@happier-dev/protocol/workflows/workflowGoalEvaluationV1';
import { withCheckedCondition, type SessionGoalCheckBatchV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { isKeepGoingTriggerTargetV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { WorkflowSessionContextV1Schema } from '@happier-dev/protocol/workflows/workflowSessionContextV1';
import { logger } from '@/ui/logger';
import type { WorkflowCoordinatorDependencies, WorkflowCoordinatorInvocation } from './coordinator';
import { isWorkflowJsonObject, type WorkflowJsonValue } from './workflowValues';

export type PublishWorkflowGoalCheck = (input: Readonly<{
  originSessionId: string;
  batch: SessionGoalCheckBatchV1;
  signal?: AbortSignal;
}>) => Promise<boolean>;

function asObject(value: WorkflowJsonValue | undefined) {
  return isWorkflowJsonObject(value) ? value : undefined;
}

function readGoal(value: WorkflowJsonValue | undefined) {
  const snapshot = WorkflowSessionContextV1Schema.safeParse(value);
  return snapshot.success ? snapshot.data.goal : undefined;
}

function address(row: WorkflowCoordinatorInvocation) {
  return { runId: row.runId, invocationRecordId: row.recordId, invocationAttempt: String(row.attempt) };
}

function readAnswers(value: WorkflowJsonValue | undefined) {
  const answers = Array.isArray(value) ? value.flatMap(item => {
    const parsed = WorkflowGoalCheckConditionAnswerV1Schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  }) : [];
  const byCondition = new Map(answers.map(answer => [answer.conditionId, answer]));
  if (byCondition.size !== answers.length) {
    // Conflicting duplicate answers do not establish that condition.
    const seen = new Set<string>();
    for (const answer of answers) {
      if (seen.has(answer.conditionId)) byCondition.delete(answer.conditionId);
      seen.add(answer.conditionId);
    }
  }
  return byCondition;
}

export function createWorkflowGoalCheckSettlement(
  publish: PublishWorkflowGoalCheck,
): NonNullable<WorkflowCoordinatorDependencies['settleStepResult']> {
  return async ({ step, invocation, execution, result }) => {
    const checker = step.id === KEEP_GOING_CHECK_STEP_ID && step.document.text === KEEP_GOING_CHECK_PROMPT;
    const second = step.id === KEEP_GOING_OPINION_STEP_ID && step.document.text === KEEP_GOING_OPINION_PROMPT;
    const output = asObject(result);
    const originSessionId = execution.originSessionId;
    if ((!checker && !second) || !output || !originSessionId || execution.sourceKey !== '$root'
      || execution.executionTarget.kind !== 'detached_run' || execution.execution.permissionMode !== 'read-only'
      || step.input[0]?.kind !== 'session_context') return result;
    if (execution.source?.kind !== 'catalog'
      || !isKeepGoingTriggerTargetV1({ kind: 'workflow', ref: execution.source.ref })) return result;
    const seenGoal = readGoal(execution.input.values[0]);
    if (checker && !seenGoal?.conditions?.length) return result;

    const retained = second ? await execution.producerBinding?.resolveWithBlock({
      blockId: KEEP_GOING_CHECK_STEP_ID, scope: { kind: 'outer', levels: 1 },
    }) : undefined;
    if (second && (retained?.row?.lifecycle !== 'completed' || retained.block?.kind !== 'step'
      || retained.block.document.text !== KEEP_GOING_CHECK_PROMPT)) return result;
    const check = retained?.row ?? invocation;
    const checkedOutput = second ? asObject(check.result) : output;
    if (!checkedOutput || (second && checkedOutput.verdict !== KEEP_GOING_OPINION_PENDING)) return result;
    const goal = second ? readGoal(check.input?.input[0]) : seenGoal;
    if (!goal?.conditions?.length || !goal.revision) {
      return checker && output.verdict === 'done' ? { ...output, verdict: 'progress' } : result;
    }
    const checkAddress = address(check);
    const opinionAddress = second && seenGoal?.id === goal.id && seenGoal.revision === goal.revision
      ? address(invocation) : undefined;
    const answers = readAnswers(checkedOutput.conditionAnswers);
    const basis = { revision: goal.revision,
      environment: execution.workspace.machineId, runner: check.runId };
    const source = { ...basis, invocation: checkAddress };
    const evidence: WorkflowGoalEvaluationInputV1['evidence'][number][] = [];
    const selections = goal.conditions.map(condition => {
      const answer = answers.get(condition.id);
      if (condition.kind === 'qualitative' && condition.proof === 'self' && answer && answer.verdict !== 'not_known') {
        evidence.push({ revision: goal.revision!, conditionId: condition.id,
          observation: { source, passed: answer.verdict === 'met' } });
      }
      const opinion = condition.kind === 'qualitative' && condition.proof === 'independent' && answer?.verdict === 'met'
        ? opinionAddress : undefined;
      if (opinion && (output.verdict === 'agree' || output.verdict === 'disagree')) {
        evidence.push({ revision: goal.revision!, conditionId: condition.id,
          opinion: { source: { ...basis, invocation: opinion }, verdict: output.verdict } });
      }
      return { conditionId: condition.id, invocation: checkAddress, ...(opinion ? { opinion } : {}) };
    });
    const judged = evaluateWorkflowGoalV1({ conditions: goal.conditions,
      expected: { revision: goal.revision, basis, selections }, evidence });
    const awaitsIndependent = checker && output.verdict === 'done' && goal.conditions.some(condition => condition.proof === 'independent')
      && judged.conditions.every((verdict, index) => {
        const condition = goal.conditions![index]!;
        return verdict.status === 'met' || (condition.kind === 'qualitative' && condition.proof === 'independent'
          && !condition.caseIds && answers.get(condition.id)?.verdict === 'met');
      });
    if (awaitsIndependent) return { ...output, verdict: KEEP_GOING_OPINION_PENDING };
    const receipts = judged.conditions.map((verdict, index) => {
      const condition = goal.conditions![index]!;
      const reason = condition.kind === 'qualitative' && condition.proof === 'self' && !condition.caseIds
        ? answers.get(condition.id)?.reason ?? 'The check could not establish this condition.'
        : condition.kind === 'measure' ? 'No selected measurement establishes this condition.'
          : condition.proof === 'person' ? 'A person still needs to assess this condition.'
            : condition.proof === 'independent' && second && opinionAddress ? (verdict.status === 'met'
              ? 'The separate checker independently agreed.' : 'The separate checker did not establish this condition.')
              : 'The available check did not establish all the required evidence.';
      return withCheckedCondition({ conditionId: condition.id, revision: goal.revision!, invocation: checkAddress,
        verdict: verdict.status, reason,
        ...(verdict.reason ? { evidenceReason: verdict.reason } : {}),
        ...(verdict.coverage ? { coverage: verdict.coverage } : {}),
        ...(verdict.evidence ? { evidence: verdict.evidence } : {}),
      }, condition);
    });
    let current = false;
    try {
      current = await publish({ originSessionId, signal: execution.signal, batch: {
        goalId: goal.id, revision: goal.revision, answers: receipts,
      } });
    } catch (error) {
      if (execution.signal?.aborted) throw error;
      logger.warnLocalFile('[WORKFLOW] Goal check evidence publication failed', { invocation: checkAddress }, error);
    }
    const met = current && judged.status === 'met';
    if (second) return output.verdict === 'agree' && !met ? { ...output, verdict: 'uncertain' } : result;
    return output.verdict === 'done' && !met ? { ...output, verdict: 'progress' } : result;
  };
}
