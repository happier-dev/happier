import { assertFiringWorkflowTriggerCurrent, type FiringWorkflowTriggerForSession } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import type { AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import {
  KEEP_GOING_CHECK_STEP_ID, KEEP_GOING_OPINION_PENDING, KEEP_GOING_SCOPE_CHANGED_FIELD, KEEP_GOING_GOAL_SOURCES_BLOCK_ID,
  isKeepGoingCheckStepV1, isKeepGoingOpinionStepV1, KeepGoingGoalSourceSnapshotV1Schema,
} from '@happier-dev/protocol/workflows/builtins/keepGoing';
import { readWorkflowGoalReviewSourceV1, WorkflowGoalCheckConditionAnswerV1Schema } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';
import { evaluateWorkflowGoalV1, readWorkflowGoalReviewEvidenceV1, type WorkflowGoalEvaluationInputV1 } from '@happier-dev/protocol/workflows/workflowGoalEvaluationV1';
import { withCheckedCondition, type SessionGoalCheckBatchV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { isKeepGoingTriggerTargetV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { WorkflowSessionContextV1Schema } from '@happier-dev/protocol/workflows/workflowSessionContextV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { WorkflowAcceptedOriginV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { readCliReviewRoundEvidence } from '@/agent/reviews/readReviewRoundEvidence';
import type { ReadGoalReviewRound } from '@/session/goalControls/goalReviewCompletion';
import type { WorkflowGoalCheckPublication } from '@/session/goalControls/publishWorkflowGoalCheck';
import { logger } from '@/ui/logger';
import { WorkflowMetricPeriodV1Schema } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import { resolveWorkflowReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { WorkflowCoordinatorDependencies, WorkflowCoordinatorInvocation, WorkflowCoordinatorStore, WorkflowStepExecutor } from './coordinator';
import { readWorkflowOriginRequester } from './workflowOriginRequester';
import { isWorkflowJsonObject, type WorkflowJsonValue } from './workflowValues';

export type PublishWorkflowGoalCheck = (input: Readonly<{
  originSessionId: string;
  batch: SessionGoalCheckBatchV1;
  signal?: AbortSignal;
}>) => Promise<WorkflowGoalCheckPublication>;

type WorkflowGoalStepExecution = Parameters<WorkflowStepExecutor>[0];

/** Reads a Review round the Goal names, for the person this check works for. */
export type ReadWorkflowGoalReviewRound = (
  round: Parameters<ReadGoalReviewRound>[0], execution: WorkflowGoalStepExecution,
) => ReturnType<ReadGoalReviewRound>;

type WorkflowGoalAccount = Readonly<{
  accountId: string;
  token: string;
  credentials: Parameters<typeof readCliReviewRoundEvidence>[1]['credentials'];
  origin: WorkflowAcceptedOriginV1 | undefined;
}>;

/** A Run touches its origin Session's Goal, and what that Goal names, only as the Account it was asked for by. */
export function isWorkflowGoalAccount({ accountId, token, credentials, origin }: WorkflowGoalAccount, originSessionId: string | undefined): boolean {
  if (originSessionId === undefined || originSessionId !== origin?.originSessionId || credentials.token !== token) return false;
  const requester = readWorkflowOriginRequester(origin)?.requester;
  return !requester || requester.accountId === accountId;
}

/** Names the Run's Account for its own Goal call. Work asked for by somebody else, or by nobody known, stays unnamed. */
export function nameWorkflowGoalAccount(context: ActionExecutorContext, accountId: string): ActionExecutorContext {
  const cause = context.actionRequestAttributionV1;
  return context.runtimeAccountId || cause && cause.requester?.accountId !== accountId
    ? context : { ...context, runtimeAccountId: accountId };
}

export function createWorkflowGoalReviewReader(params: WorkflowGoalAccount & Readonly<{
  serverHttpBaseUrl: string;
  execute: Parameters<typeof readCliReviewRoundEvidence>[1]['execute'];
  buildActionContext: (execution: WorkflowGoalStepExecution) => ActionExecutorContext | Promise<ActionExecutorContext>;
}>): ReadWorkflowGoalReviewRound {
  return async (address, execution) => {
    if (!isWorkflowGoalAccount(params, execution.originSessionId)) {
      return { address, admitted: false, reason: 'action_account_scope_changed' };
    }
    // An ordinary Run's context can lack its Account, and the reader refuses work that names nobody.
    const context = { ...await params.buildActionContext(execution), runtimeAccountId: params.accountId };
    return await readCliReviewRoundEvidence(address, { credentials: params.credentials, serverHttpBaseUrl: params.serverHttpBaseUrl,
      execute: params.execute, context: execution.signal ? { ...context, signal: execution.signal } : context });
  };
}

export async function readWorkflowGoalCheckBatchForTrigger(
  batch: SessionGoalCheckBatchV1,
  firing: FiringWorkflowTriggerForSession,
  read: (id: string) => Promise<AutomationDefinitionDetail | null>,
): Promise<SessionGoalCheckBatchV1> {
  const row = await read(firing.automationId);
  try {
    assertFiringWorkflowTriggerCurrent(row, firing);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'currentness_conflict') {
      return { ...batch, triggerChanged: true };
    }
    throw error;
  }
  return batch;
}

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

function answerKey(conditionId: string, caseId?: string) {
  return JSON.stringify([conditionId, caseId ?? null]);
}

function readAnswers(value: WorkflowJsonValue | undefined) {
  const answers = Array.isArray(value) ? value.flatMap(item => {
    const parsed = WorkflowGoalCheckConditionAnswerV1Schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  }) : [];
  const byCriterion = new Map(answers.map(answer => [answerKey(answer.conditionId, answer.caseId), answer]));
  if (byCriterion.size !== answers.length) {
    // A duplicate answer leaves only that criterion address unproved.
    const seen = new Set<string>();
    for (const answer of answers) {
      const key = answerKey(answer.conditionId, answer.caseId);
      if (seen.has(key)) byCriterion.delete(key);
      seen.add(key);
    }
  }
  return byCriterion;
}

export function createWorkflowGoalCheckSettlement(
  publish: PublishWorkflowGoalCheck,
  store: Pick<WorkflowCoordinatorStore, 'readCurrent'>,
  readReviewRound: ReadWorkflowGoalReviewRound,
): NonNullable<WorkflowCoordinatorDependencies['settleStepResult']> {
  return async ({ step, invocation, execution, result }) => {
    const checker = isKeepGoingCheckStepV1(step);
    const second = isKeepGoingOpinionStepV1(step);
    const output = asObject(result);
    const originSessionId = execution.originSessionId;
    if ((!checker && !second) || !output || !originSessionId || execution.sourceKey !== '$root'
      || execution.executionTarget.kind !== 'detached_run' || execution.execution.permissionMode !== 'read-only'
      || step.input[0]?.kind !== 'session_context' || step.input[0].session !== undefined) return result;
    if (execution.source?.kind !== 'catalog'
      || !isKeepGoingTriggerTargetV1({ kind: 'workflow', ref: execution.source.ref })) return result;
    const seenGoal = readGoal(execution.input.values[0]);

    const retained = second ? await execution.producerBinding?.resolveWithBlock({
      blockId: KEEP_GOING_CHECK_STEP_ID, scope: { kind: 'outer', levels: 1 },
    }) : undefined;
    if (second && (retained?.row?.lifecycle !== 'completed' || !retained.block || !('kind' in retained.block) || retained.block.kind !== 'step'
      || !isKeepGoingCheckStepV1(retained.block))) return result;
    const check = retained?.row ?? invocation;
    const checkedOutput = second ? asObject(check.result) : output;
    if (!checkedOutput || (second && checkedOutput.verdict !== KEEP_GOING_OPINION_PENDING)) return result;
    const observedGoal = second ? readGoal(check.input?.input[0]) : seenGoal;
    const sourceSnapshot = execution.source?.kind === 'catalog' && execution.source.ref === 'builtin:keep-going'
      ? KeepGoingGoalSourceSnapshotV1Schema.safeParse(second ? check.input?.input[1] : execution.input.values[1])
      : undefined;
    const admitted = sourceSnapshot?.success ? sourceSnapshot.data : undefined;
    const sourceGroup = admitted ? await execution.producerBinding?.resolveWithBlock({
      blockId: KEEP_GOING_GOAL_SOURCES_BLOCK_ID, scope: second ? { kind: 'outer', levels: 1 } : { kind: 'current' },
    }) : undefined;
    const sourceRow = sourceGroup?.row;
    const sourceBlock = sourceGroup?.block;
    const sourceLeaves = sourceBlock && 'kind' in sourceBlock && sourceBlock.kind === 'if' ? sourceBlock.then : [];
    const evaluatedSources = admitted && sourceRow?.container?.kind === 'if' && sourceRow.container.selected === 'then'
      ? await Promise.all(admitted.sources.map(async (selected, index) => ({
          selected,
          leaf: sourceLeaves[index],
          row: await store.readCurrent({ runId: check.runId, blockId: selected.blockId, scope: sourceRow.path.scope,
            parentKey: sourceRow.key, memberOrdinal: String(index) }),
        })))
      : [];
    const sourceByCondition = new Map(evaluatedSources.map(item => [item.selected.conditionId, item]));
    const editedAfterRead = admitted && evaluatedSources.length > 0
      && (observedGoal?.id !== admitted.goalId || observedGoal.revision !== admitted.revision);
    const goal = editedAfterRead
      ? { id: admitted.goalId, revision: admitted.revision, conditions: admitted.conditions, conditionAnswers: undefined }
      : observedGoal;
    if (checker && !goal?.conditions?.length && evaluatedSources.length === 0) return result;
    if (!goal?.conditions?.length || !goal.revision) {
      return checker && output.verdict === 'done' ? { ...output, verdict: 'progress' } : result;
    }
    const checkAddress = address(check);
    const opinionAddress = second && seenGoal?.id === goal.id && seenGoal.revision === goal.revision
      ? address(invocation) : undefined;
    const answers = readAnswers(checkedOutput.conditionAnswers);
    const opinionAnswers = opinionAddress ? readAnswers(output.conditionAnswers) : undefined;
    const revision = goal.revision;
    const basis = { revision, environment: execution.workspace.machineId, runner: check.runId };
    const source = { ...basis, invocation: checkAddress };
    const evidence: WorkflowGoalEvaluationInputV1['evidence'][number][] = [];
    type Selection = WorkflowGoalEvaluationInputV1['expected']['selections'][number];
    const periodByCondition = new Map<string, NonNullable<Selection['period']>>();
    const selections = goal.conditions.flatMap(condition => {
      if (readWorkflowGoalReviewSourceV1(condition)) return [];
      const receipt = goal.conditionAnswers?.find(item =>
        'person' in item && item.conditionId === condition.id && item.revision === revision);
      const person = receipt && 'person' in receipt ? receipt.person : undefined;
      const cases = condition.kind === 'qualitative' && condition.proof === 'person' && person
        ? [undefined] : condition.caseIds ?? [undefined];
      const measured = condition.kind === 'measure' ? sourceByCondition.get(condition.id) : undefined;
      const row = measured?.row;
      const readingAddress = row ? address(row) : undefined;
      const addressed = row?.reading;
      const requested = measured?.selected.reading;
      let requestedPeriod = requested?.range;
      if (requested && !requestedPeriod && row?.execution?.kind === 'action') {
        // Use the range resolved for this invocation, even if a period closed while the check ran.
        const leaf = measured?.leaf;
        const binding = leaf?.kind === 'action' && leaf.id === row.blockId ? leaf.input.input : undefined;
        const rangeField = binding?.kind === 'object'
          ? Object.entries(binding.fields).find(([, operand]) => operand.kind === 'metric_series_range')?.[0]
          : undefined;
        if (rangeField !== undefined) {
          requestedPeriod = WorkflowMetricPeriodV1Schema.safeParse(asObject(row.execution.input.input)?.[rangeField]).data;
        }
      }
      const reading = addressed && (requested
        ? resolveWorkflowReadingV1(addressed.reading, requested, requestedPeriod)
        : addressed.reading);
      const period = requested
        ? requestedPeriod
        : (reading?.kind === 'value' || reading?.kind === 'series' ? reading.period : undefined);

      if (period && !condition.caseIds) periodByCondition.set(condition.id, period);

      return cases.map((caseId): Selection => {
        const criterion = { conditionId: condition.id, ...(caseId !== undefined ? { caseId } : {}) };
        const position = { revision, ...criterion };
        const key = answerKey(condition.id, caseId);
        const answer = answers.get(key);
        if (condition.kind === 'qualitative' && condition.proof === 'self' && answer && answer.verdict !== 'not_known') {
          evidence.push({ ...position, observation: { source, passed: answer.verdict === 'met' } });
        }
        const opinion = condition.proof === 'independent' && (condition.kind === 'measure' || answer?.verdict === 'met')
          ? opinionAddress : undefined;
        if (opinion) {
          const caseAnswer = opinionAnswers?.get(key);
          if (caseId !== undefined && caseAnswer) {
            evidence.push({ ...position, independentCheck: { invocation: opinion, revision,
              status: caseAnswer.verdict, detail: caseAnswer.reason } });
          } else if (caseId === undefined && (output.verdict === 'agree' || output.verdict === 'disagree')) {
            evidence.push({ ...position, opinion: { source: { ...basis, invocation: opinion }, verdict: output.verdict } });
          }
        }
        if (person) evidence.push({ ...position, person });
        const selection = { ...criterion, ...(person ? { person } : {}), ...(opinion ? { opinion } : {}) };
        if (condition.kind !== 'measure') return { ...selection, invocation: checkAddress };
        if (!row || !readingAddress) return selection;
        if (row.lifecycle === 'failed' || !addressed || !reading) {
          evidence.push({ ...position, sourceFailure: { invocation: readingAddress, code: row.reason ?? 'missing_report' } });
          return { ...selection, invocation: readingAddress };
        }
        if (caseId === undefined || reading.kind === 'unavailable') {
          evidence.push({ ...position, reading: { ...addressed, reading } });
        } else if (reading.kind === 'value' && reading.caseValues && Object.hasOwn(reading.caseValues, caseId)) {
          evidence.push({ ...position, reading: { ...addressed, reading: { ...reading, value: reading.caseValues[caseId]! } } });
        }
        const selected = { ...selection, invocation: readingAddress, ...(period ? { period } : {}) };
        if (requested) return { ...selected, readingCatalogAction: requested.action };
        if ('kind' in addressed.source) return selected;
        const { revision: sourceRevision, environment, runner } = addressed.source;
        return { ...selected, readingBasis: { revision: sourceRevision, environment, runner } };
      });
    });
    evidence.push(...await readWorkflowGoalReviewEvidenceV1({ revision, conditions: goal.conditions },
      round => readReviewRound(round, execution)));
    const judged = evaluateWorkflowGoalV1({ conditions: goal.conditions,
      expected: { revision, basis, selections }, evidence });
    const awaitsIndependent = checker && output.verdict === 'done' && goal.conditions.some(condition =>
      condition.proof === 'independent' && !readWorkflowGoalReviewSourceV1(condition))
      && judged.conditions.every((verdict, index) => {
        const condition = goal.conditions![index]!;
        if (verdict.status === 'met') return true;
        if (condition.proof !== 'independent' || readWorkflowGoalReviewSourceV1(condition)) return false;
        return (verdict.cases ?? [verdict]).every(item => condition.kind === 'measure'
          ? item.reason === 'proof_missing' && item.value !== undefined
          : answers.get(answerKey(condition.id, 'caseId' in item ? item.caseId : undefined))?.verdict === 'met');
      });
    if (awaitsIndependent) return { ...output, verdict: KEEP_GOING_OPINION_PENDING };
    const receipts = judged.conditions.flatMap((verdict, index) => {
      const condition = goal.conditions![index]!;
      if (readWorkflowGoalReviewSourceV1(condition)) return [];
      const period = periodByCondition.get(condition.id);
      const reason = condition.kind === 'qualitative' && condition.proof === 'self' && !condition.caseIds
        ? answers.get(answerKey(condition.id))?.reason ?? 'The check could not establish this condition.'
        : condition.kind === 'measure' ? (verdict.coverage
            ? 'The reported cases were compared with the target.'
            : verdict.value === undefined ? 'No selected measurement establishes this condition.'
              : 'The selected measurement was compared with the target.')
          : condition.proof === 'person' ? (verdict.status === 'not_known'
            ? 'A person still needs to assess this condition.' : 'A person answered this condition.')
            : condition.proof === 'independent' && second && opinionAddress ? (verdict.status === 'met'
              ? 'The separate checker independently agreed.' : 'The separate checker did not establish this condition.')
              : 'The available check did not establish all the required evidence.';
      return [withCheckedCondition({ conditionId: condition.id, revision, invocation: checkAddress,
        verdict: verdict.status, reason,
        ...(verdict.reason ? { evidenceReason: verdict.reason } : {}),
        ...(verdict.sourceFailure ? { sourceFailure: verdict.sourceFailure } : {}),
        ...(condition.kind === 'measure' && verdict.value !== undefined && period
          ? { value: { value: verdict.value, unit: condition.unit, period } } : {}),
        ...(verdict.coverage ? { coverage: verdict.coverage } : {}),
        ...(verdict.evidence ? { evidence: condition.caseIds
          ? [...new Map(verdict.evidence.map(reference => [JSON.stringify(reference), reference])).values()]
          : verdict.evidence } : {}),
      }, condition)];
    });
    const metReviewConditionIds = goal.conditions.flatMap((condition, index) =>
      readWorkflowGoalReviewSourceV1(condition) && judged.conditions[index]?.status === 'met' ? [condition.id] : []);
    let publication: WorkflowGoalCheckPublication = 'unavailable';
    try {
      publication = await publish({ originSessionId, signal: execution.signal, batch: {
        goalId: goal.id, revision, answers: receipts,
        ...(metReviewConditionIds.length ? { metReviewConditionIds } : {}),
      } });
    } catch (error) {
      if (execution.signal?.aborted) throw error;
      logger.warnLocalFile('[WORKFLOW] Goal check evidence publication failed', { invocation: checkAddress }, error);
    }
    if (publication === 'changed') {
      return { ...output, [KEEP_GOING_SCOPE_CHANGED_FIELD]: true,
        ...(checker ? { verdict: 'progress' } : {}) };
    }
    // A Goal that was reached while this check worked needs no further round, whatever the check found.
    if (publication === 'reached') {
      if (checker) return { ...output, verdict: 'done' };
      return output.verdict === 'agree' ? result : { ...output, [KEEP_GOING_SCOPE_CHANGED_FIELD]: true };
    }
    const met = publication === 'current' && judged.status === 'met';
    if (second) return output.verdict === 'agree' && !met ? { ...output, verdict: 'uncertain' } : result;
    return output.verdict === 'done' && !met ? { ...output, verdict: 'progress' } : result;
  };
}
