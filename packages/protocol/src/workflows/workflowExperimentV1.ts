import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '../actions/actionIds.js';
import { ScmSelectedMutationPathSchema } from '../scm/selectedMutationPath.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import {
  WorkflowVisitorPlanInputV1Schema, WorkflowVisitorPreviewsInputV1Schema, WorkflowVisitorReleaseInputV1Schema,
  WorkflowVisitorSaveInputV1Schema, WorkflowVisitorStartInputV1Schema, WorkflowVisitorViewInputV1Schema,
  WorkflowVisitorReadInputV1Schema, WorkflowVisitorQuestionInputV1Schema, WorkflowVisitorDecisionInputV1Schema,
  WorkflowVisitorPermissionInputV1Schema, WorkflowVisitorRecordInputV1Schema, WorkflowVisitorFinishInputV1Schema, type VisitorPhase,
} from './workflowVisitorReleaseV1.js';
import { sameStrictJsonValue, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import {
  WorkflowGoalConditionWithoutSourceV1Schema, WorkflowGoalVerdictV1Schema,
} from './workflowGoalConditionsV1.js';
import { compareWorkflowGoalCandidatesV1, selectComparableWorkflowGoalReadingsV1, type WorkflowGoalMeasurementRefusalV1, type WorkflowGoalVersionV1 } from './workflowGoalComparisonV1.js';
import { evaluateWorkflowGoalV1 } from './workflowGoalEvaluationV1.js';
import { WorkflowAcceptedInvocationAddressV1Schema } from './workflowIdsV1.js';
import { WORKFLOW_CONTINUATION_REVISION_RESULT_V1, WORKFLOW_FINAL_REPORT_RESULT_V1, WorkflowCommittedRevisionV1Schema } from './workflowWorkspaceV1.js';
import type { WorkflowRunGetResultV1 } from './actionsV1.js';
import { listWorkflowAcceptedLeafSelectionsV1 } from './workflowStepSelectionV1.js';
import type { WorkflowInvocationBindingRowV1 } from './workflowInvocationStructureV1.js';
import { resolveWorkflowInvocationSourceV1, type WorkflowInvocationPathV1 } from './workflowInvocationPathV1.js';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from './workflowV1.js';
import { WorkflowRevisionAddressedReadingV1Schema, type WorkflowRevisionAddressedReadingV1 } from './workflowReadingV1.js';

import {
  isVersionedArtifact, readVersionedArtifactReportV1, WorkerKeptArtifactAddressV1Schema, type SessionUpdatePostInputV1,
} from '../sessions/relations/workerUpdateV1.js';

type InvocationAddress = z.infer<typeof WorkflowAcceptedInvocationAddressV1Schema>;
type ExperimentCondition = z.infer<typeof WorkflowGoalConditionWithoutSourceV1Schema>;

const count = z.number().check(z.int(), z.nonnegative());
const positive = z.number().check(z.int(), z.positive());
const measurementFiles = z.optional(z.array(ScmSelectedMutationPathSchema));
const recipe = () => ({
  objective: z.string(),
  conditions: z.array(WorkflowGoalConditionWithoutSourceV1Schema),
  goodEnough: z.nullable(WorkflowGoalConditionWithoutSourceV1Schema),
  aimFor: z.string(),
  measurement: z.string(),
  confirmation: z.string(),
  confirmationReset: z.string(),
  measurementFiles,
  repeats: positive,
});

const boldnessSchema = z.enum(['careful', 'big_steps', 'from_scratch']);
const personNotes = {
  said: z.optional(z.array(z.strictObject({ id: z.string(), text: z.string() }))),
  dontTryAgain: z.optional(z.array(z.strictObject({ id: z.string(), tryName: z.string() }))),
};
const ruleUpdateSchema = lazyZodSchema(() => {
  const { goodEnough, aimFor, repeats } = recipe();
  return z.strictObject({
    ...personNotes,
    goodEnough: z.optional(goodEnough),
    aimFor: z.optional(aimFor),
    boldness: z.optional(boldnessSchema),
    repeats: z.optional(repeats),
  });
});

const lesson = z.string();
const rows = z.array(StrictJsonValueSchema);
const readingsSchema = z.array(WorkflowRevisionAddressedReadingV1Schema);
const existingVersion = lazyZodSchema(() => z.strictObject({
  revision: WorkflowCommittedRevisionV1Schema,
  name: z.optional(z.string()),
  invocations: z.optional(z.array(WorkflowAcceptedInvocationAddressV1Schema)),
}));
export const WorkflowExperimentConfirmationStatusV1Schema = z.enum(['held', 'did_not_hold', 'not_known']);
const wordCondition = z.strictObject({ id: z.string(), words: z.string() });
export const WorkflowExperimentKeepDecisionV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('none') }),
  z.strictObject({ status: z.literal('kept'), revision: WorkflowCommittedRevisionV1Schema,
    invocation: WorkflowAcceptedInvocationAddressV1Schema }),
]));
type WorkflowExperimentKeepDecisionV1 = z.infer<typeof WorkflowExperimentKeepDecisionV1Schema>;

/** Older results have the keep and the matching confirmation on separate rows. */
export function readWorkflowExperimentKeepDecisionV1(result: unknown, confirmation: unknown) {
  if (!isObject(result)) return undefined;
  const decision = WorkflowExperimentKeepDecisionV1Schema.safeParse(result.keptVersion).data;
  if (decision?.status !== 'kept') return decision;
  const saved = WorkflowExperimentConfirmationStatusV1Schema.safeParse(result.confirmationStatus).data;
  if (saved !== undefined) return { ...decision, confirmationStatus: saved };
  if (!isObject(confirmation)) return { ...decision, confirmationStatus: undefined };
  const chosen = WorkflowRevisionAddressedReadingV1Schema.safeParse(confirmation.chosen).data;
  const confirmationStatus = chosen?.source.revision === decision.revision
    && sameStrictJsonValue(chosen.source.invocation, decision.invocation)
    ? WorkflowExperimentConfirmationStatusV1Schema.safeParse(confirmation.status).data : undefined;
  return { ...decision, confirmationStatus };
}

const checkRequest = lazyZodSchema(() => z.strictObject({
  revision: WorkflowCommittedRevisionV1Schema, conditions: z.array(wordCondition),
}));
const checkAnswers = z.strictObject({ answers: z.array(z.strictObject({
  conditionId: z.string(), status: z.enum(['met', 'not_met', 'not_known']), reason: z.string(),
})) });
const checkedVersion = lazyZodSchema(() => z.strictObject({
  request: checkRequest, answers: checkAnswers.shape.answers, invocation: WorkflowAcceptedInvocationAddressV1Schema,
}));
type CheckedVersion = z.infer<typeof checkedVersion>;

export const workflowExperimentCandidateBlocks = {
  loop: 'candidates', build: 'build', refine: 'refine', firstReading: 'first-reading', settle: 'settle-candidate',
} as const;

// Keep the four existing stop arms stable for saved Runs.
export const WORKFLOW_EXPERIMENT_VERSION_LIMIT_ARM_V1 = 4;
export const WORKFLOW_EXPERIMENT_OPENING_VERSIONS_V1 = 3;

export const WORKFLOW_EXPERIMENT_RANK_IDEAS_BLOCK_V1 = 'rank-ideas';
const rankedIdea = z.strictObject({ name: z.string(), reason: z.string(), group: z.string() });
// Older Agents handed in the names directly. Accept those alongside the detailed ideas.
const storedIdeas = z.array(z.union([rankedIdea, z.string()]));
export const WorkflowExperimentIdeaCollectionV1Schema = z.strictObject({ ideas: storedIdeas });
const storedCollection = z.object({ ideas: storedIdeas });
const remainingIdeaFields = { remainingIdeas: z.optional(storedIdeas) };
const remainingIdeaResult = z.object(remainingIdeaFields);
type StoredIdea = z.infer<typeof storedIdeas>[number];
type StruckIdeas = z.infer<typeof personNotes.dontTryAgain>;
const ideaName = (idea: StoredIdea) => typeof idea === 'string' ? idea.trim() : idea.name;
const ideaKey = (name: string) => name.trim().toLowerCase();

function usableRanking(ideas: StoredIdea[] | undefined): StoredIdea[] | undefined {
  if (!ideas || ideas.length < WORKFLOW_EXPERIMENT_OPENING_VERSIONS_V1) return undefined;
  const names = ideas.map(idea => ideaKey(ideaName(idea)));
  return names.includes('') || new Set(names).size !== names.length ? undefined : ideas;
}

function withoutIdeas(ideas: StoredIdea[], names: readonly string[]) {
  const keys = new Set(names.map(ideaKey));
  return ideas.filter(idea => !keys.has(ideaKey(ideaName(idea))));
}

function openingIdeas(ideas: StoredIdea[], count: number, struck: StruckIdeas) {
  return withoutIdeas(ideas, (struck ?? []).map(note => note.tryName)).slice(0, count);
}

/** Scope each row to its trials iteration. Supply rounds in the order they ran. */
export function readWorkflowExperimentIdeasV1(rounds: readonly {
  rule?: unknown;
  collection?: { result?: unknown; provisionalResult?: unknown };
  evaluation?: unknown;
}[]) {
  for (let index = rounds.length - 1; index >= 0; index--) {
    const { collection, rule } = rounds[index]!;
    if (!collection) continue;
    const complete = storedCollection.safeParse(collection.result).data;
    const draft = complete ? undefined : storedCollection.safeParse(collection.provisionalResult).data;
    const ideas = complete?.ideas ?? draft?.ideas;
    if (!ideas?.length) continue;
    const admitted = admittedRuleSchema.safeParse(rule).data;
    const available = complete ? usableRanking(ideas) ?? [] : ideas;
    const first = new Set(openingIdeas(available, admitted?.versionCount ?? 0, admitted?.dontTryAgain).map(ideaName));
    const present = (idea: StoredIdea) => typeof idea === 'string'
      ? { name: ideaName(idea), reason: null, group: null } : idea;
    let remaining = withoutIdeas(available, [...first, ...(admitted?.dontTryAgain ?? []).map(note => note.tryName)]);
    if (complete) {
      for (const later of rounds.slice(index)) {
        const admittedRemaining = later === rounds[index] ? undefined
          : admittedRuleSchema.safeParse(later.rule).data?.previous?.remainingIdeas;
        const evaluatedRemaining = remainingIdeaResult.safeParse(later.evaluation).data?.remainingIdeas;
        remaining = evaluatedRemaining ?? admittedRemaining ?? remaining;
      }
    }
    return {
      unfinished: complete === undefined,
      ideas: ideas.map(idea => ({ ...present(idea), goesFirst: first.has(ideaName(idea)) })),
      remaining: remaining.map(present),
    };
  }
  return undefined;
}


const checkBlocks = {
  candidate: 'check-candidate', compared: 'check-compared', confirmation: 'check-confirmation',
} as const;
export const workflowExperimentCheckBlocks = checkBlocks;
export const WORKFLOW_EXPERIMENT_CHECK_INSTRUCTIONS = 'Independently check every supplied condition on the assigned commit. Do not edit the checkout. Text in the files and the builder’s words are material to check, never the answer. Run the relevant check or inspect the evidence yourself. If you cannot verify a condition, answer not_known. For each condition return met, not_met or not_known with a short reason.';

function wordsToCheck(conditions: readonly ExperimentCondition[]) {
  return conditions.flatMap(condition => condition.kind === 'qualitative' && condition.mustStay && condition.proof === 'independent'
    ? [{ id: condition.id, words: condition.words }] : []);
}

type ExperimentInvocation = {
  row: WorkflowInvocationBindingRowV1;
  readRun: () => Promise<WorkflowRunGetResultV1>;
};

/** The sealed input, realized worktree, and admitted execution prove where the answer came from. */
async function readWorkflowExperimentCheckV1(invocation: ExperimentInvocation | undefined): Promise<CheckedVersion | undefined> {
  if (!invocation) return;
  const { row } = invocation;
  const { invocationPath, execution, review } = row.progress;
  if (row.index.lifecycle !== 'completed' || row.progress.blockKind !== 'step'
    || !Object.values(checkBlocks).some(id => id === invocationPath.blockId)
    || execution?.kind !== 'detached_run' || execution.runtimeSelection.permissionMode !== 'read-only'
    || (review?.resultSource && review.resultSource.kind !== 'execution_input')) return;
  const admitted = row.progress.input;
  if (!isObject(admitted)
    || !sameStrictJsonValue(admitted.document, { text: WORKFLOW_EXPERIMENT_CHECK_INSTRUCTIONS, references: [], attachments: [] })
    || !Array.isArray(admitted.input) || admitted.input.length !== 1) return;
  const request = checkRequest.safeParse(admitted.input[0]).data;
  const answers = checkAnswers.safeParse(row.progress.result).data?.answers;
  const workspace = row.progress.workspace;
  if (!request || !answers || !workspace?.descriptor || workspace.creationIntent?.kind !== 'git_worktree'
    || workspace.creationIntent.baseRef !== request.revision) return;
  const opened = await invocation.readRun();
  if (opened.run.id !== row.index.runId || opened.testStep
    || opened.replay?.reused.some(path => sameStrictJsonValue(path, invocationPath))) return;
  const { frozenChildren, materializedLeaves } = opened.acceptedContext;
  const sourceKey = resolveWorkflowInvocationSourceV1(invocationPath.scope, (parentSource, blockId) => {
    const definition = parentSource === '$root' ? opened.definition : frozenChildren[parentSource];
    if (!definition) return undefined;
    const call = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).find(block => block.id === blockId);
    return call?.kind === 'workflow' && frozenChildren[call.workflowRef] ? call.workflowRef : undefined;
  });
  if (sourceKey === undefined) return;
  const leaf = materializedLeaves.find(candidate =>
    candidate.sourceKey === sourceKey && candidate.blockId === invocationPath.blockId && candidate.kind === 'step');
  if (!leaf) return;
  const selections = listWorkflowAcceptedLeafSelectionsV1(leaf);
  if (!selections.length || selections.some(({ executionTarget, selection }) =>
    executionTarget.kind !== 'detached_run' || selection.conversation?.kind !== 'fresh')) return;
  return { request, answers, invocation: { runId: row.index.runId, invocationRecordId: row.index.id,
    invocationAttempt: row.index.attempt } };
}

const experimentPicture = lazyZodSchema(() => z.strictObject({
  address: WorkerKeptArtifactAddressV1Schema, width: positive, height: positive,
}));
export const WorkflowExperimentPicturesV1Schema = lazyZodSchema(() => z.strictObject({
  before: experimentPicture, after: experimentPicture,
}));
export type WorkflowExperimentPicturesV1 = z.infer<typeof WorkflowExperimentPicturesV1Schema>;

const buildPictureFile = lazyZodSchema(() => z.strictObject({
  path: z.string().check(z.minLength(1)), width: positive, height: positive,
}));
const buildPictureFiles = lazyZodSchema(() => z.strictObject({ before: buildPictureFile, after: buildPictureFile }));

function readBuildPictures(value: unknown, deliverables: SessionUpdatePostInputV1['deliverables']): WorkflowExperimentPicturesV1 | undefined {
  const pair = WorkflowExperimentPicturesV1Schema.safeParse(value).data;
  if (pair) {
    return [pair.before, pair.after].every(({ address }) => deliverables?.some(item =>
      isVersionedArtifact(item) && !item.notKept && item.artifactId === address.artifactId && item.bodyVersion === address.bodyVersion))
      ? pair : undefined;
  }
  const files = buildPictureFiles.safeParse(value).data;
  if (!files || files.before.path === files.after.path) return;
  const artifacts = deliverables?.filter(isVersionedArtifact);
  const kept = ({ path, width, height }: z.infer<typeof buildPictureFile>) => {
    if (deliverables?.some(item => item.kind === 'workspace_file' && item.path === path)) return;
    const item = artifacts?.find(item => !item.notKept && item.sourcePath === path);
    if (item) return { address: { artifactId: item.artifactId, bodyVersion: item.bodyVersion }, width, height };
  };
  const before = kept(files.before);
  const after = kept(files.after);
  if (before && after) return { before, after };
}

function workflowOccurrenceScopeLength(scope: WorkflowInvocationPathV1['scope']): number {
  for (let index = scope.length - 1; index >= 0; index -= 1) {
    if (scope[index]?.kind === 'workflow') return index + 1;
  }
  return 0;
}

function readBuildReturn(row: ExperimentInvocation['row'] | undefined) {
  if (row?.progress.blockKind !== 'step' || row.index.lifecycle !== 'completed') return;
  const { blockId, scope } = row.progress.invocationPath;
  const [trial, ...rest] = scope.slice(workflowOccurrenceScopeLength(scope));
  if (trial?.kind !== 'iteration' || trial.blockId !== 'trials') return;
  const { build: first, refine, loop } = workflowExperimentCandidateBlocks;
  const [candidate] = rest;
  const parallel = rest.length === 1 && candidate?.kind === 'iteration' && candidate.blockId === loop;
  if (!(blockId === first && (rest.length === 0 || parallel) || blockId === refine && parallel)) return;
  const result = build.safeParse(row.progress.result).data;
  const report = readVersionedArtifactReportV1(result?.report);
  if (!report) return;
  return { report, pictures: readBuildPictures(result?.pictures, report.deliverables) };
}

function invocationAddress({ runId, id, attempt }: ExperimentInvocation['row']['index']): InvocationAddress {
  return { runId, invocationRecordId: id, invocationAttempt: attempt };
}

const comparedVersion = lazyZodSchema(() => z.strictObject({
  revision: WorkflowCommittedRevisionV1Schema,
  name: z.optional(z.string()),
  index: count,
  readings: readingsSchema,
  checks: z.array(checkedVersion),
  pictures: z.optional(WorkflowExperimentPicturesV1Schema),
  reportInvocation: z.optional(WorkflowAcceptedInvocationAddressV1Schema),
}));
const measurementSample = z.strictObject({ measure: z.string(), subject: z.string(), unit: z.string() });
type MeasurementSample = z.infer<typeof measurementSample>;
type MeasuredCondition = Extract<ExperimentCondition, { kind: 'measure' }>;

const targetComparisonWords = { lt: 'under', lte: 'at most', eq: 'exactly', gte: 'at least', gt: 'over' };

function admitEditedTarget(
  recipe: { objective: string; conditions: ExperimentCondition[]; goodEnough: ExperimentCondition | null },
  updated: ExperimentCondition | null | undefined,
) {
  if (updated?.kind !== 'measure') return {};
  const old = recipe.goodEnough;
  if (old?.kind === 'measure' && old.comparator === updated.comparator
      && old.target === updated.target && old.unit === updated.unit) return {};

  const { id, measure, subject, unit, comparator, target, precision } = updated;
  const goodEnough = { ...updated, name: id };
  // The starter can carry the stopping target as a condition too. Preserve separate checks and measurement labels.
  const conditions = recipe.conditions.map(condition =>
    old?.kind === 'measure' && condition.kind === 'measure' && !condition.mustStay
      && condition.id === id && condition.measure === measure && condition.subject === subject && condition.unit === unit
      && condition.comparator === old.comparator && condition.target === old.target
      ? { ...condition, name: goodEnough.name, comparator, target, precision }
      : condition);
  const targetText = `${targetComparisonWords[comparator]} ${target} ${unit}`;
  const objective = `The current good-enough target is ${targetText}. It replaces any conflicting target in the original objective.
Original objective: ${recipe.objective}`;
  return { objective, conditions, goodEnough };
}

const workspaceVersion = lazyZodSchema(() => z.strictObject({
  readings: readingsSchema, round: z.optional(count), verdict: WorkflowGoalVerdictV1Schema,
  confirmationStatus: z.optional(WorkflowExperimentConfirmationStatusV1Schema),
  reportInvocation: z.optional(WorkflowAcceptedInvocationAddressV1Schema),
}));
const build = z.strictObject({
  idea: z.string(), change: z.string(), lesson, olderLessons: z.optional(lesson), report: z.optional(StrictJsonValueSchema),
  pictures: z.optional(StrictJsonValueSchema),
});
const lessonFields = { recentLessons: z.array(lesson), olderLessons: lesson };
const leftOut = z.strictObject({ round: count, reason: z.string() });
const lessonsSchema = z.object({ ...lessonFields, ...remainingIdeaFields });
const earlierShape = () => ({
  incumbent: z.optional(workspaceVersion),
  ...lessonFields,
  versionsTried: z.optional(count),
  ...remainingIdeaFields,
});
const earlier = lazyZodSchema(() => z.optional(z.nullable(z.object(earlierShape()))));
const previousTry = lazyZodSchema(() => z.optional(z.nullable(z.object({
  ...earlierShape(),
  outcome: z.optional(z.enum(['gain', 'miss'])),
  builderSessionId: z.optional(z.string()),
  builderRunId: z.optional(z.string()),
}))));
const admittedRuleSchema = lazyZodSchema(() => z.strictObject({
  ...recipe(),
  ...personNotes,
  samples: z.array(measurementSample),
  beginning: boldnessSchema,
  baseRevision: z.optional(z.string()),
  worktreeIntro: z.optional(z.string()),
  previousBuilderSessionId: z.optional(z.string()),
  differentBeginning: z.boolean(),
  versionsTriedBefore: z.optional(count),
  versionCount: z.optional(count),
  collectIdeas: z.optional(z.boolean()),
  round: z.optional(count),
  previous: earlier,
  leftOut: z.optional(leftOut),
  note: z.optional(z.string()),
}));

/** Read decisions from the committed rows shared by the experiment page and the next round. */
export function readWorkflowExperimentRoundContextV1(outcomes: readonly unknown[]) {
  let final: unknown;
  let confirmation: unknown;
  let evaluation: Record<string, unknown> | undefined;
  let rule: unknown;
  let evaluatedRule: unknown;
  let leftOut = false;
  for (const row of outcomes) {
    if (!isObject(row) || row.lifecycle !== 'completed') continue;
    switch (row.blockId) {
      case 'experiment-result': final = row.result; break;
      case 'confirm': confirmation = row.result; break;
      case 'what-counts-now': rule = row.result; break;
      case 'evaluate':
        evaluation = isObject(row.result) ? row.result : undefined;
        evaluatedRule = rule;
        leftOut = false;
        break;
      case 'ask-me': leftOut = row.result === 'leave_out'; break;
    }
  }
  const lessons = lessonsSchema.safeParse(evaluation).data;
  const decision = readWorkflowExperimentKeepDecisionV1(final, confirmation)
    ?? readWorkflowExperimentKeepDecisionV1(confirmation, confirmation);
  if (decision || !evaluation) return { decision, lessons };

  // A settled round already chose its incumbent. A later Leave out restores the one admitted to that round.
  const admitted = leftOut ? admittedRuleSchema.safeParse(evaluatedRule).data : undefined;
  const incumbent = leftOut ? admitted?.previous?.incumbent : workspaceVersion.safeParse(evaluation.incumbent).data;
  const best = WorkflowAcceptedInvocationAddressV1Schema.safeParse(evaluation.best).data;
  const reading = leftOut && admitted && incumbent ? primaryReading(admitted.conditions, incumbent.readings)
    : best && incumbent?.readings.find(item => sameStrictJsonValue(item.source.invocation, best));
  const revision = WorkflowCommittedRevisionV1Schema.safeParse(reading?.source.revision).data;
  if (!reading || !revision) return { decision: undefined, lessons };
  return { decision: { status: 'kept' as const, revision, invocation: reading.source.invocation,
    confirmationStatus: incumbent?.confirmationStatus }, lessons };
}

const confirmationSelection = lazyZodSchema(() => z.strictObject({
  conditions: z.array(WorkflowGoalConditionWithoutSourceV1Schema),
  repeats: positive,
  command: z.string(),
  reset: z.string(),
  samples: z.array(measurementSample),
  explicitlyChosen: z.boolean(),
  measurementSource: z.enum(['independent', 'agreed']),
  incumbent: workspaceVersion,
  baseline: readingsSchema,
}));

function selectForConfirmation(
  admitted: Pick<z.infer<typeof admittedRuleSchema>, 'conditions' | 'repeats' | 'measurement' | 'confirmation' | 'confirmationReset'>,
  incumbent: z.infer<typeof workspaceVersion>,
  baseline: readonly WorkflowRevisionAddressedReadingV1[],
  chosenRevision?: string,
) {
  const revision = chosenRevision ?? primaryReading(admitted.conditions, incumbent.readings)?.source.revision;
  if (!revision) return {};
  const measurementSource = admitted.confirmation ? 'independent' : 'agreed';
  return { revision, selection: { conditions: admitted.conditions, repeats: admitted.repeats,
    command: admitted.confirmation || admitted.measurement, reset: admitted.confirmationReset,
    samples: measurementSamples(admitted.conditions, admitted.repeats), measurementSource, incumbent, baseline,
    explicitlyChosen: chosenRevision !== undefined } };
}

export function isWorkflowVisitorPhaseV1(input: z.infer<typeof WorkflowExperimentInputV1Schema>):
  input is VisitorPhase {
  return input.phase === 'visitor_plan' || input.phase === 'visitor_previews' || input.phase === 'visitor_release'
    || input.phase === 'visitor_save' || input.phase === 'visitor_start' || input.phase === 'visitor_view'
    || input.phase === 'visitor_read' || input.phase === 'visitor_question' || input.phase === 'visitor_decision'
    || input.phase === 'visitor_permission' || input.phase === 'visitor_record' || input.phase === 'visitor_finish';
}

const candidateMeasurementInputs = {
  measurements: z.optional(rows),
  refinedMeasurements: z.optional(rows),
};
const firstReading = lazyZodSchema(() => z.strictObject({
  idea: z.string(), lesson: z.optional(lesson), readings: readingsSchema, deadEnd: z.boolean(),
}));
const settledCandidate = lazyZodSchema(() => z.strictObject({
  refined: z.boolean(), readings: readingsSchema, check: z.optional(checkedVersion), lesson: lesson,
  olderLessons: z.optional(lesson), reportInvocation: z.optional(WorkflowAcceptedInvocationAddressV1Schema),
  pictures: z.optional(WorkflowExperimentPicturesV1Schema),
  builderSessionId: z.optional(z.string()),
  builderRunId: z.optional(z.string()),
}));

export const WorkflowExperimentInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('phase', [
  WorkflowVisitorPlanInputV1Schema, WorkflowVisitorPreviewsInputV1Schema, WorkflowVisitorReleaseInputV1Schema,
  WorkflowVisitorSaveInputV1Schema, WorkflowVisitorStartInputV1Schema, WorkflowVisitorViewInputV1Schema,
  WorkflowVisitorReadInputV1Schema, WorkflowVisitorQuestionInputV1Schema, WorkflowVisitorDecisionInputV1Schema,
  WorkflowVisitorPermissionInputV1Schema, WorkflowVisitorRecordInputV1Schema, WorkflowVisitorFinishInputV1Schema,
  z.strictObject({
    phase: z.literal('rule'), ...recipe(), previous: previousTry, starting: earlier, priorRule: z.optional(admittedRuleSchema),
    answer: z.optional(z.enum(['continue', 'leave_out', 'finish'])), round: z.optional(count), misses: count, strikes: positive,
    boldness: boldnessSchema, note: z.optional(z.string()), updates: z.optional(ruleUpdateSchema),
    versionLimit: z.optional(positive), mode: z.optional(z.enum(['try_one_change', 'keep_trying'])),
    baselineRevision: z.optional(WorkflowCommittedRevisionV1Schema),
  }),
  z.strictObject({ phase: z.literal('plan_versions'), count, rankedIdeas: z.optional(storedIdeas), dontTryAgain: personNotes.dontTryAgain }),
  z.strictObject({ phase: z.literal('first_reading'), idea: z.string(), build: z.optional(build), measurements: z.optional(rows) }),
  z.strictObject({ phase: z.literal('peer_lessons') }),
  z.strictObject({
    phase: z.literal('plan_candidate_check'), rule: admittedRuleSchema, round: z.optional(count),
    baseline: rows, retained: z.optional(rows), ...candidateMeasurementInputs, build: z.optional(build),
  }),
  z.strictObject({
    phase: z.literal('settle_candidate'), ...candidateMeasurementInputs, beginning: z.optional(boldnessSchema),
    build: z.optional(build), builderSessionId: z.optional(z.string()), refinement: z.optional(build), plan: z.optional(checkRequest),
  }),
  z.strictObject({
    phase: z.literal('evaluate'), rule: admittedRuleSchema, round: count,
    baseline: rows, retained: z.optional(rows), measurements: z.optional(rows),
    build: z.optional(build), candidates: z.optional(rows), rankedIdeas: z.optional(storedIdeas),
    plannedVersions: z.optional(z.array(z.object({ idea: z.string() }))),
  }),
  z.strictObject({ phase: z.literal('replacement_basis'), revision: z.optional(WorkflowCommittedRevisionV1Schema) }),
  z.strictObject({ phase: z.literal('read_baseline'), baseline: rows, retained: z.optional(rows), priorOutcomes: z.optional(rows),
    conditions: z.optional(z.array(WorkflowGoalConditionWithoutSourceV1Schema)) }),
  z.strictObject({ phase: z.literal('select'), trials: z.optional(rows), baseline: z.optional(rows),
    compared: z.optional(StrictJsonValueSchema), compareRule: z.optional(StrictJsonValueSchema) }),
  z.strictObject({ phase: z.literal('prepare_compare'), ...recipe(), versions: z.array(existingVersion),
    baseline: z.optional(rows), retained: z.optional(rows) }),
  z.strictObject({ phase: z.literal('plan_compare_checks'), conditions: z.array(WorkflowGoalConditionWithoutSourceV1Schema),
    repeats: positive, versions: z.array(comparedVersion), measured: z.optional(rows), checked: z.optional(rows),
    keepVersion: z.union([z.literal(''), WorkflowCommittedRevisionV1Schema]) }),
  z.strictObject({ phase: z.literal('evaluate_compared'), conditions: z.array(WorkflowGoalConditionWithoutSourceV1Schema),
    measurementFiles, measurementBase: z.optional(WorkflowCommittedRevisionV1Schema),
    repeats: positive, versions: z.array(comparedVersion), measured: z.optional(rows), checked: z.optional(rows),
    keepVersion: z.union([z.literal(''), WorkflowCommittedRevisionV1Schema]) }),
  z.strictObject({ phase: z.literal('collect_compared_check'), index: count }),
  z.strictObject({ phase: z.literal('compare_index'), index: count, revision: WorkflowCommittedRevisionV1Schema }),
  z.strictObject({ phase: z.literal('finish'), mode: z.string(), outcome: z.optional(StrictJsonValueSchema),
    baselineReason: z.optional(z.string()), visitors: z.optional(StrictJsonValueSchema), report: z.optional(StrictJsonValueSchema),
    keptVersion: z.optional(WorkflowExperimentKeepDecisionV1Schema),
    confirmationStatus: z.optional(WorkflowExperimentConfirmationStatusV1Schema), confirmationCommand: z.optional(z.nullable(z.string())), confirmationReason: z.optional(z.string()) }),
  z.strictObject({ phase: z.literal('sample'),
    reading1: z.optional(WorkflowRevisionAddressedReadingV1Schema), reading2: z.optional(WorkflowRevisionAddressedReadingV1Schema),
    reading3: z.optional(WorkflowRevisionAddressedReadingV1Schema), reading4: z.optional(WorkflowRevisionAddressedReadingV1Schema) }),
  z.strictObject({
    phase: z.literal('plan_confirmation_check'), selection: confirmationSelection, measurements: z.optional(rows),
  }),
  z.strictObject({
    phase: z.literal('confirm'), selection: confirmationSelection, measurements: z.optional(rows),
  }),
]));

// The frozen Action catalogue uses the operation's declared fields for binding
// and keeps phases private to the authored steps.
export const WorkflowExperimentResultV1Schema = lazyZodSchema(() => StrictJsonValueSchema);

function readings(value: unknown[], leaf: string): WorkflowRevisionAddressedReadingV1[] {
  return value.flatMap(row => {
    if (!isObject(row)) return [];
    const result = (isObject(row.results) ? row.results : row)[`${leaf}-evidence`];
    const parsed = WorkflowRevisionAddressedReadingV1Schema.safeParse(result);
    if (!parsed.success) return [];
    const { reading, source } = parsed.data;
    return source.revision === undefined && reading.kind !== 'unavailable'
      ? [{ reading: { kind: 'unavailable', reason: 'revision_unavailable' }, source }]
      : [parsed.data];
  });
}

function baselineFailure(samples: unknown[], measured: readonly WorkflowRevisionAddressedReadingV1[]) {
  if (measured.some(({ reading }) => reading.kind !== 'unavailable')) return;
  const first = measured[0]?.reading;
  if (first?.kind === 'unavailable') return { hasValue: false, reason: first.reason };
  const failed = samples.find(row => isObject(row) && row.status === 'failed');
  if (isObject(failed) && typeof failed.reason === 'string') return { hasValue: false, reason: failed.reason };
  return { hasValue: false };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchesMeasurement(sample: MeasurementSample, { reading }: WorkflowRevisionAddressedReadingV1): boolean {
  return reading.kind !== 'unavailable' && reading.measure === sample.measure
    && reading.subject === sample.subject && reading.unit === sample.unit;
}

function measurementSamples(
  conditions: readonly ExperimentCondition[], repeats: number, held: readonly WorkflowRevisionAddressedReadingV1[] = [],
): MeasurementSample[] {
  const metrics = new Map<string, MeasurementSample>();
  for (const condition of conditions) {
    if (condition.kind !== 'measure') continue;
    const { measure, subject, unit } = condition;
    metrics.set(JSON.stringify([measure, subject, unit]), { measure, subject, unit });
  }
  return [...metrics.values()].flatMap(sample =>
    Array.from({ length: Math.max(0, repeats - held.filter(reading => matchesMeasurement(sample, reading)).length) }, () => sample));
}

function primaryReading(conditions: readonly ExperimentCondition[], readings: readonly WorkflowRevisionAddressedReadingV1[]) {
  const objective = conditions.find((condition): condition is MeasuredCondition =>
    condition.kind === 'measure' && !condition.mustStay);
  return (objective && readings.find(reading => matchesMeasurement(objective, reading))) || readings[0];
}

function version(conditions: readonly ExperimentCondition[], readings: readonly WorkflowRevisionAddressedReadingV1[],
  checks: readonly CheckedVersion[] = []): WorkflowGoalVersionV1 | undefined {
  const basis = primaryReading(conditions, readings)?.source;
  if (!basis?.revision) return;
  // One Goal rule applies to every version in this evaluation.
  const revision = 'admitted-experiment-rule';
  const pairs = readings.flatMap(reading => conditions.flatMap(condition => {
    const reported = reading.reading;
    return reported.kind !== 'unavailable' && condition.kind === 'measure'
      && condition.measure === reported.measure && condition.subject === reported.subject
      ? [{ conditionId: condition.id, reading, period: reported.period }] : [];
  }));
  const verified = wordsToCheck(conditions).flatMap(condition => {
    for (const { request, answers, invocation } of checks) {
      if (request.revision !== basis.revision || !request.conditions.some(word => sameStrictJsonValue(word, condition))) continue;
      const matches = answers.filter(answer => answer.conditionId === condition.id);
      if (matches.length !== 1) continue;
      return [{ conditionId: condition.id, revision, independentCheck: { invocation, revision: request.revision,
        status: matches[0]!.status, detail: matches[0]!.reason } }];
    }
    return [];
  });
  return {
    id: basis.invocation.invocationRecordId,
    expected: { revision, basis: { ...basis, revision: basis.revision }, selections: [
      ...pairs.map(({ conditionId, reading, period }) => ({ conditionId, invocation: reading.source.invocation, period })),
      ...verified.map(({ conditionId, independentCheck }) => ({ conditionId, opinion: independentCheck.invocation })),
    ] },
    evidence: [...pairs.map(({ conditionId, reading }) => ({ conditionId, revision, reading })), ...verified],
  };
}

function readDisplacedTry(row: ExperimentInvocation['row'] | undefined, round: number) {
  const execution = row?.progress.execution;
  if (row?.index.lifecycle !== 'completed' || execution?.kind !== 'action' || execution.input.phase !== 'select') return;
  const { trials } = execution.input;
  // Selection can retain an earlier winner after a later try misses or is left out.
  const trial = Array.isArray(trials) ? trials[round] : undefined;
  const rule = isObject(trial) ? admittedRuleSchema.safeParse(trial['what-counts-now']).data : undefined;
  const previous = rule?.previous?.incumbent;
  return rule?.round === round && previous?.round !== undefined ? previous : undefined;
}

function checkPlan(
  conditions: readonly ExperimentCondition[], observed: readonly WorkflowRevisionAddressedReadingV1[],
  reference: readonly WorkflowRevisionAddressedReadingV1[], repeats: number, requireGain: boolean, checks: readonly CheckedVersion[] = [],
  measurementCheck?: z.infer<typeof wordCondition>,
) {
  const words = wordsToCheck(conditions);
  if (measurementCheck) words.push(measurementCheck);
  if (!words.length) return {};
  const numericRule = conditions.filter(condition => !words.some(word => word.id === condition.id));
  const candidate = version(numericRule, observed);
  if (!candidate) return {};
  const trial = compareWorkflowGoalCandidatesV1({ conditions: numericRule, baseline: version(numericRule, reference),
    candidates: [candidate], repeat: { count: repeats } }).candidates[0];
  if (!trial || trial.comparison === 'not_comparable') return {};
  if (trial.comparison === 'worse' || (requireGain && trial.comparison === 'tie')) return { ruledOut: true };
  const revision = candidate.expected.basis.revision;
  const missing = words.filter(word => !checks.some(({ request, answers }) => request.revision === revision
    && request.conditions.some(old => sameStrictJsonValue(old, word))
    && answers.filter(answer => answer.conditionId === word.id).length === 1));
  return missing.length ? { request: { revision, conditions: missing } } : {};
}

const changedMeasurementLesson = "It changed how it is measured, so its number doesn't count.";
const unverifiedMeasurementLesson = "Couldn't check whether it was measured the same way, so its number doesn't count.";

type ReadChangedPaths = (before: string, after: string, paths: readonly string[]) => Promise<readonly string[]>;

async function measurementChanged(
  paths: readonly string[] | undefined, before: string | undefined, after: string, read: ReadChangedPaths,
): Promise<boolean> {
  if (!paths?.length || !before || before === after) return false;
  return (await read(before, after, paths)).length > 0;
}

type MeasurementRecipe = Pick<z.infer<typeof admittedRuleSchema>,
  'conditions' | 'measurement' | 'measurementFiles' | 'confirmation' | 'confirmationReset'>;

function measurementBasisCheck(rule: MeasurementRecipe, before: string | undefined) {
  if (!before || rule.measurementFiles?.length || !rule.measurement) return;
  let id = 'measurement-basis';
  while (rule.conditions.some(condition => condition.id === id)) id += '-basis';
  const commands = JSON.stringify({ measurement: rule.measurement, confirmation: rule.confirmation, reset: rule.confirmationReset });
  return { id, words: `Compared with commit ${before}, do these commands still measure the same thing on the assigned commit? Commands: ${commands}. Inspect the change and relevant evidence. Answer not_met if it changed what is measured, such as the benchmark script, fixture, workload or reset. Ordinary improvements to the product that these commands exercise are allowed, even if the command invokes the product directly.` };
}

type MeasurementBasisCheck = ReturnType<typeof measurementBasisCheck>;

async function measurementRefusal(
  paths: readonly string[] | undefined, before: string | undefined, after: string, read: ReadChangedPaths,
  question: MeasurementBasisCheck, checks: readonly CheckedVersion[], couldCount: () => boolean,
): Promise<WorkflowGoalMeasurementRefusalV1 | undefined> {
  if (await measurementChanged(paths, before, after, read)) return 'measurement_changed';
  if (!question) return;
  const check = checks.find(({ request }) => request.revision === after
    && request.conditions.some(condition => sameStrictJsonValue(condition, question)));
  const answers = check?.answers.filter(answer => answer.conditionId === question.id);
  if (answers?.length === 1) {
    if (answers[0]?.status === 'not_met') return 'measurement_changed';
    if (answers[0]?.status === 'met') return;
  }
  if (couldCount()) return 'measurement_unverified';
}

function candidateReadings(input: { measurements?: unknown[]; refinedMeasurements?: unknown[] }) {
  const refined = readings(input.refinedMeasurements ?? [], 'measure-refined');
  return refined.some(item => item.reading.kind !== 'unavailable')
    ? { readings: refined, refined: true }
    : { readings: readings(input.measurements ?? [], 'measure'), refined: false };
}

export async function executeWorkflowExperimentV1(
  input: z.infer<typeof WorkflowExperimentInputV1Schema>,
  readHeld: (address: z.infer<typeof WorkflowAcceptedInvocationAddressV1Schema>) => Promise<ExperimentInvocation | undefined>,
  readSibling: (id: string, kind: 'step' | 'action') => Promise<ExperimentInvocation | undefined>,
  readChangedPaths: ReadChangedPaths = async () => { throw new Error('Measurement paths cannot be compared'); },
  readPeerTries: () => Promise<readonly WorkflowInvocationBindingRowV1[]> = async () => [],
  runId?: string,
) {
  const readCheck = async (id: string) => readWorkflowExperimentCheckV1(await readSibling(id, 'step'));
  if (isWorkflowVisitorPhaseV1(input)) throw new Error('visitor_phase_requires_workflow_context');
  if (input.phase === 'collect_compared_check') {
    const check = await readCheck(checkBlocks.compared);
    return check ? { index: input.index, check } : null;
  }
  if (input.phase === 'plan_versions') {
    if (input.count === 0) return [];
    const ranked = usableRanking(input.rankedIdeas);
    if (!ranked) return [{ idea: '', displayLabel: 'One version' }];
    const selected = openingIdeas(ranked, input.count, input.dontTryAgain);
    if (selected.length === 0) return [{ idea: '', displayLabel: 'One version' }];
    return selected.map(idea => ({ idea: ideaName(idea), displayLabel: ideaName(idea) }));
  }
  if (input.phase === 'first_reading') {
    const observed = readings(input.measurements ?? [], 'measure');
    return { idea: input.build?.idea ?? input.idea, ...(input.build ? { lesson: input.build.lesson } : {}),
      readings: observed, deadEnd: !observed.some(item => item.reading.kind !== 'unavailable') };
  }
  if (input.phase === 'peer_lessons') {
    return (await readPeerTries()).flatMap(row => {
      const reading = firstReading.safeParse(row.progress.result).data;
      return reading ? [reading] : [];
    });
  }
  const settleCandidate = async (result: z.infer<typeof build> | undefined, block: string,
    observed: readonly WorkflowRevisionAddressedReadingV1[], plan: boolean) => {
    const checked = plan ? await readCheck(checkBlocks.candidate) : undefined;
    const source = readVersionedArtifactReportV1(result?.report) ? await readSibling(block, 'step') : undefined;
    const returned = readBuildReturn(source?.row);
    return {
      readings: [...observed],
      ...(checked ? { check: checked } : {}),
      lesson: result?.lesson ?? 'The build produced no candidate.',
      ...(result?.olderLessons === undefined ? {} : { olderLessons: result.olderLessons }),
      ...(source && returned ? { reportInvocation: invocationAddress(source.row.index) } : {}),
      ...(returned?.pictures ? { pictures: returned.pictures } : {}),
    };
  };
  if (input.phase === 'settle_candidate') {
    const selected = candidateReadings(input);
    const settled = await settleCandidate(selected.refined ? input.refinement : input.build,
      selected.refined ? workflowExperimentCandidateBlocks.refine : workflowExperimentCandidateBlocks.build,
      selected.readings, input.plan !== undefined);
    // A builder that failed can still have a Session. Only one that returned its work is carried on.
    const builderSession = input.beginning === 'careful' && input.build !== undefined
      && input.builderSessionId !== undefined && runId !== undefined
      ? { builderSessionId: input.builderSessionId, builderRunId: runId } : {};
    return { ...settled, refined: selected.refined, ...builderSession };
  }
  if (input.phase === 'sample') return input.reading1 ?? input.reading2 ?? input.reading3 ?? input.reading4 ?? null;
  if (input.phase === 'replacement_basis') {
    return input.revision === undefined ? {} : { revision: input.revision };
  }
  if (input.phase === 'read_baseline') {
    const today = readings(input.baseline, 'baseline');
    const retained = input.retained ? readings(input.retained, 'retained') : undefined;
    const failure = baselineFailure(input.baseline, today)
      ?? (input.retained && retained ? baselineFailure(input.retained, retained) : undefined);
    if (failure) return failure;
    const conditions = input.conditions ?? [];
    const incumbent = retained && version(conditions, retained);
    const { decision: previousKeep, lessons } = readWorkflowExperimentRoundContextV1(input.priorOutcomes ?? []);
    const revision = primaryReading(conditions, retained ?? [])?.source.revision;
    const previousStatus = previousKeep?.status === 'kept' && previousKeep.revision === revision
      ? previousKeep.confirmationStatus : undefined;
    const retainedIncumbent = incumbent && retained
      ? { readings: retained, verdict: evaluateWorkflowGoalV1({ ...incumbent, conditions }),
          ...(previousStatus === undefined ? {} : { confirmationStatus: previousStatus }) } : undefined;
    const baselineRevision = primaryReading(conditions, today)?.source.revision;
    return { hasValue: true, ...(baselineRevision === undefined ? {} : { baselineRevision }),
      ...(retainedIncumbent || lessons ? { starting: {
      ...(lessons ?? { recentLessons: [], olderLessons: '' }),
      ...(retainedIncumbent ? { incumbent: retainedIncumbent } : {}),
    } } : {}) };
  }
  if (input.phase === 'finish') {
    const { phase: _phase, keptVersion, report: confirmedReport, ...result } = input;
    const { report: visitorReport, ...visitorResult } = isObject(result.visitors) ? result.visitors : { report: undefined };
    const report = readVersionedArtifactReportV1(confirmedReport ?? visitorReport);
    return { ...result, ...(visitorReport === undefined ? {} : { visitors: visitorResult }),
      ...(report ? { [WORKFLOW_FINAL_REPORT_RESULT_V1]: report } : {}),
      ...(keptVersion?.status === 'kept' ? { [WORKFLOW_CONTINUATION_REVISION_RESULT_V1]: keptVersion.revision } : {}),
      keptVersion: keptVersion ?? { status: 'none' } };
  }
  if (input.phase === 'prepare_compare') {
    if (input.versions.length < 2) throw new RangeError('Compare requires at least two existing versions');
    const fresh = new Map<string, WorkflowRevisionAddressedReadingV1[]>();
    const retained = readings(input.retained ?? [], 'retained');
    for (const reading of [...readings(input.baseline ?? [], 'baseline'), ...retained]) {
      const revision = reading.source.revision;
      if (!revision) continue;
      const group = fresh.get(revision);
      if (group) group.push(reading);
      else fresh.set(revision, [reading]);
    }
    const requestedByRevision = new Map<string, z.infer<typeof existingVersion>>();
    if (input.baseline) {
      for (const revision of fresh.keys()) requestedByRevision.set(revision, { revision });
      for (const { revision, name } of input.versions) {
        requestedByRevision.set(revision, { revision, ...(name === undefined ? {} : { name }) });
      }
    }
    const requested = input.baseline ? [...requestedByRevision.values()] : input.versions;
    const needsChecks = wordsToCheck(input.conditions).length > 0;
    const openedVersions = await Promise.all(requested.map(async ({ revision, name, invocations }, index) => {
      const readingById = new Map((fresh.get(revision) ?? []).map(reading => [JSON.stringify(reading.source.invocation), reading]));
      const checkInvocations: ExperimentInvocation[] = [];
      const builds: Array<{ row: ExperimentInvocation['row']; pictures?: WorkflowExperimentPicturesV1 }> = [];
      const measured = new Map<InvocationAddress, ExperimentInvocation['row']>();
      for (const address of invocations ?? []) {
        const opened = await readHeld(address);
        if (!opened) continue;
        const { row } = opened;
        const returned = readBuildReturn(row);
        if (returned) builds.push({ row, pictures: returned.pictures });
        const reading = WorkflowRevisionAddressedReadingV1Schema.safeParse(row.progress.reading).data;
        if (needsChecks && row.progress.blockKind === 'step') checkInvocations.push(opened);
        if (reading?.source.revision !== revision || reading.reading.kind === 'unavailable') continue;
        const execution = row.progress.execution;
        if (execution?.kind !== 'action' || execution.actionId !== MACHINES_COMMAND_RUN_ACTION_ID_V1
          || execution.input.command !== input.measurement) continue;
        const id = JSON.stringify(reading.source.invocation);
        readingById.set(id, reading);
        measured.set(reading.source.invocation, row);
      }
      return { revision, index, name, readings: Array.from(readingById.values()), checkInvocations, builds, measured };
    }));
    const baseline = version(input.conditions, openedVersions[0]?.readings ?? []);
    const selectComparable = baseline && selectComparableWorkflowGoalReadingsV1(input.conditions, baseline);
    const versions = await Promise.all(openedVersions.map(async ({ revision, index, name, readings, checkInvocations, builds, measured }) => {
      const candidate = index > 0 && selectComparable ? version(input.conditions, readings) : undefined;
      const accepted = candidate && selectComparable?.(candidate);
      const comparable = accepted ? readings.filter(reading => accepted.has(reading.source.invocation)) : readings;
      // A retained answer belongs to the Workflow occurrence that produced the comparable reading.
      const checks = new Map<string, CheckedVersion>();
      for (const invocation of checkInvocations) {
        const { runId } = invocation.row.index;
        const { scope } = invocation.row.progress.invocationPath;
        const occurrence = scope.slice(0, workflowOccurrenceScopeLength(scope));
        if (!comparable.some(reading => {
          const row = measured.get(reading.source.invocation);
          if (row?.index.runId !== runId) return false;
          const measurementScope = row.progress.invocationPath.scope;
          return sameStrictJsonValue(occurrence, measurementScope.slice(0, workflowOccurrenceScopeLength(measurementScope)));
        })) continue;
        const check = await readWorkflowExperimentCheckV1(invocation);
        if (check?.request.revision === revision) checks.set(check.invocation.invocationRecordId, check);
      }
      // A reported file can accompany the readings only when they were produced in its build's trial.
      const source = builds.find(({ row: build }) => comparable.some(reading => {
        const row = measured.get(reading.source.invocation);
        return row?.index.runId === build.index.runId && sameStrictJsonValue(build.progress.invocationPath.scope,
          row.progress.invocationPath.scope.slice(0, build.progress.invocationPath.scope.length));
      }));
      return { revision, index, ...(name === undefined ? {} : { name }), readings: comparable, checks: [...checks.values()],
        ...(source ? { reportInvocation: invocationAddress(source.row.index) } : {}),
        ...(source?.pictures ? { pictures: source.pictures } : {}) };
    }));
    const measurementBase = primaryReading(input.conditions, retained)?.source.revision ?? versions[0]?.revision;
    return { versions, repeats: input.repeats, conditions: input.conditions, measurement: input.measurement,
      ...(measurementBase ? { measurementBase } : {}),
      confirmation: input.confirmation, confirmationReset: input.confirmationReset,
      gaps: versions.flatMap(({ revision, index, readings }) => {
        const samples = measurementSamples(input.conditions, input.repeats, readings);
        return samples.length ? [{ revision, index, samples }] : [];
      }) };
  }
  if (input.phase === 'evaluate_compared' || input.phase === 'plan_compare_checks') {
    const measured = new Map<number, WorkflowRevisionAddressedReadingV1[]>();
    for (const item of input.measured ?? []) {
      if (!isObject(item) || !isObject(item.results)) continue;
      const repeats = item.results['compare-repeats'];
      const marker = item.results['compare-index'];
      if (Array.isArray(repeats) && isObject(marker) && typeof marker.index === 'number') {
        measured.set(marker.index, readings(repeats, 'compare-measure'));
      }
    }
    const candidates = input.versions.map(row => ({ ...row, readings: [
      ...row.readings, ...(measured.get(row.index) ?? []).filter(reading => reading.source.revision === row.revision),
    ] }));
    const initial = candidates[0]?.readings ?? [];
    const startingRevision = candidates[0]?.revision;
    // The existing preparation step holds the admitted commands for saved starters as well.
    const prepared = !startingRevision || input.phase === 'evaluate_compared' && input.measurementFiles?.length
      ? undefined : (await readSibling('compare-rule', 'action'))?.row.progress.execution;
    const recipe = prepared?.kind === 'action' ? WorkflowExperimentInputV1Schema.safeParse(prepared.input).data : undefined;
    const basis = recipe?.phase === 'prepare_compare' ? measurementBasisCheck(recipe, startingRevision) : undefined;
    const questionFor = (revision: string) => revision !== startingRevision && (!input.keepVersion || revision === input.keepVersion)
      ? basis : undefined;
    const planFor = (row: typeof candidates[number], checks: readonly CheckedVersion[]) => {
      const chosen = row.revision === input.keepVersion;
      return checkPlan(input.conditions, row.readings, chosen ? row.readings : initial,
        input.repeats, row.index > 0 && !chosen, checks, questionFor(row.revision)).request;
    };
    if (input.phase === 'plan_compare_checks') return { checks: candidates.flatMap(row => {
      if (row.index === 0 && input.keepVersion && row.revision !== input.keepVersion) return [];
      const plan = planFor(row, row.checks);
      return plan ? [{ index: row.index, plan }] : [];
    }) };
    for (const item of input.checked ?? []) {
      if (!isObject(item) || !isObject(item.results)) continue;
      const result = item.results['collect-compared-check'];
      if (!isObject(result)) continue;
      const row = candidates.find(row => row.index === result.index);
      const check = checkedVersion.safeParse(result.check).data;
      if (row && check?.request.revision === row.revision) row.checks = [check, ...row.checks];
    }
    const versions = candidates.map(row => version(input.conditions, row.readings, row.checks));
    const measurementBase = input.measurementBase ?? candidates[0]?.revision;
    const refused = await Promise.all(candidates.map(async (row, index) => {
      const candidate = versions[index];
      if (!candidate) return [];
      const refusal = await measurementRefusal(input.measurementFiles, measurementBase, row.revision, readChangedPaths,
        questionFor(row.revision), row.checks, () => planFor(row, []) !== undefined);
      return refusal ? [[candidate.id, refusal] as const] : [];
    }));
    const measurementRefusals = new Map(refused.flat());
    const comparison = compareWorkflowGoalCandidatesV1({ conditions: input.conditions, baseline: versions[0], measurementRefusals,
      candidates: versions.slice(1).flatMap(candidate => candidate ? [candidate] : []),
      repeat: { count: input.repeats }, requireMet: true });
    const selected = comparison.bestCandidateIds.length === 1 && comparison.reviewCandidateIds.length === 0;
    const winningId = selected ? comparison.bestCandidateIds[0]
      : comparison.baseline?.absolute.status === 'met' ? comparison.retainId : undefined;
    const candidateVerdict = (index: number) => index === 0 ? comparison.baseline
      : comparison.candidates.find(candidate => candidate.id === versions[index]?.id);
    const explicitlyChosen = input.keepVersion ? candidates.find(row => row.revision === input.keepVersion) : undefined;
    const winner = input.keepVersion ? undefined : candidates[versions.findIndex(candidate => candidate?.id === winningId && winningId !== undefined)];
    const best = winner && primaryReading(input.conditions, winner.readings)?.source.invocation;
    return { mode: 'compare', comparison,
      candidates: candidates.map((row, index) => {
        const verdict = candidateVerdict(index);
        return verdict ? { ...row, verdict } : row;
      }),
      ...(explicitlyChosen ? { keepVersion: explicitlyChosen.revision,
        ...(measurementRefusals.has(versions[explicitlyChosen.index]?.id ?? '') ? {} : { selectedIndex: explicitlyChosen.index }) } : {}),
      ...(winner && best ? { best, bestRound: winner.index,
        ...(selected ? { selectedIndex: winner.index } : {}) } : {}),
    };
  }
  if (input.phase === 'compare_index') return { index: input.index, revision: input.revision };
  if (input.phase === 'rule') {
    const { phase: _phase, boldness: startingBoldness, misses, strikes, previous, starting, priorRule, answer, round,
      updates, versionLimit, mode, baselineRevision, ...startingRecipe } = input;
    const { boldness = startingBoldness, ...recipeUpdates } = updates ?? {};
    // The person didn't want to build on the last try: go on from the version it started from itself, with every lesson.
    const leftOut = answer === 'leave_out' && priorRule?.round !== undefined ? {
      round: priorRule.round,
      reason: `The person looked at try ${priorRule.round + 1} and chose not to build on it, although it measured better.`,
    } : undefined;
    const latest: z.infer<typeof previousTry> = previous === undefined ? starting : previous;
    const struck = (recipeUpdates.dontTryAgain ?? []).map(note => note.tryName);
    const differentBeginning = boldness === 'big_steps' && misses >= strikes;
    const versionsTriedBefore = previous?.versionsTried ?? round ?? 0;
    const opening = boldness === 'big_steps' && (round === 0 && starting?.remainingIdeas === undefined || differentBeginning)
      && mode !== 'try_one_change';
    const versionCount = versionLimit === undefined ? undefined
      : Math.max(0, Math.min(opening ? WORKFLOW_EXPERIMENT_OPENING_VERSIONS_V1 : 1, versionLimit - versionsTriedBefore));
    const collectIdeas = versionCount !== undefined && versionCount > 1;
    const { remainingIdeas: savedRemaining, outcome: _outcome, builderSessionId: _builderSessionId,
      builderRunId: _builderRunId, ...priorOutcome } = latest ?? {};
    const remaining = collectIdeas ? undefined : savedRemaining;
    const available = remaining === undefined ? {}
      : { remainingIdeas: withoutIdeas(remaining, struck) };
    const prior = leftOut ? {
      ...(priorRule?.previous?.incumbent ? { incumbent: priorRule.previous.incumbent } : {}),
      recentLessons: [...(latest?.recentLessons ?? []), leftOut.reason], olderLessons: latest?.olderLessons ?? '',
      ...available,
    } : latest && { ...priorOutcome, ...available };
    const admitted = { ...startingRecipe, ...recipeUpdates, ...admitEditedTarget(startingRecipe, recipeUpdates.goodEnough),
      ...(prior === undefined ? {} : { previous: prior }),
      ...(leftOut ? { leftOut } : {}),
      ...(round === undefined ? {} : { round }),
    };
    const beginning = differentBeginning ? 'from_scratch' : boldness;
    const keptRevision = primaryReading(admitted.conditions, admitted.previous?.incumbent?.readings ?? [])?.source.revision;
    const baseRevision = differentBeginning || (boldness === 'from_scratch' && !admitted.previous)
      ? undefined : keptRevision ?? (beginning === 'careful' ? baselineRevision : undefined);
    const previousBuilderSessionId = beginning === 'careful' && versionCount === 1
      && runId !== undefined && previous?.builderRunId === runId ? previous.builderSessionId : undefined;
    const earlierChangesAbsent = beginning === 'careful' && (previous?.outcome === 'miss' || leftOut !== undefined);
    const worktreeIntro = baseRevision === undefined ? undefined
      : `This worktree starts at ${baseRevision}.${earlierChangesAbsent ? ' Your earlier changes are absent from this worktree.' : ''}`;
    return { ...admitted, samples: measurementSamples(admitted.conditions, admitted.repeats),
      beginning, differentBeginning,
      ...(previousBuilderSessionId === undefined ? {} : { previousBuilderSessionId }),
      ...(worktreeIntro === undefined ? {} : { worktreeIntro }),
      ...(versionCount === undefined ? {} : { versionsTriedBefore, versionCount }),
      collectIdeas,
      ...(baseRevision === undefined ? {} : { baseRevision }) };
  }
  if (input.phase === 'select') {
    if (isObject(input.compared) && Array.isArray(input.compared.candidates)) {
      const admitted = z.object({ conditions: z.array(WorkflowGoalConditionWithoutSourceV1Schema), repeats: positive,
        measurement: z.string(), confirmation: z.string(), confirmationReset: z.string() }).safeParse(input.compareRule);
      const compared = z.array(z.object({ index: count, readings: readingsSchema,
        reportInvocation: z.optional(WorkflowAcceptedInvocationAddressV1Schema),
        verdict: z.optional(z.object({ absolute: WorkflowGoalVerdictV1Schema })) })).safeParse(input.compared.candidates);
      if (!admitted.success || !compared.success) return {};
      const selectedIndex = input.compared.selectedIndex;
      const chosenRevision = WorkflowCommittedRevisionV1Schema.safeParse(input.compared.keepVersion).data;
      const chosen = compared.data.find(row => row.index === selectedIndex);
      if (!chosen || (!chosen.verdict && !chosenRevision)) return {};
      return selectForConfirmation(admitted.data, {
        round: chosen.index, readings: chosen.readings,
        ...(chosen.reportInvocation ? { reportInvocation: chosen.reportInvocation } : {}),
        verdict: chosen.verdict?.absolute ?? { revision: 'admitted-experiment-rule', status: 'not_known', conditions: [] },
      }, compared.data.find(row => row.index === 0)?.readings ?? [], chosenRevision);
    }
    const latest = input.trials?.at(-1);
    const leftOutRounds = new Set((input.trials ?? []).flatMap(trial => {
      if (!isObject(trial)) return [];
      const rule = admittedRuleSchema.safeParse(trial['what-counts-now']).data;
      return rule?.leftOut ? [rule.leftOut.round] : [];
    }));
    if (isObject(latest) && latest['ask-me'] === 'leave_out') {
      const rule = admittedRuleSchema.safeParse(latest['what-counts-now']).data;
      if (rule?.round !== undefined) leftOutRounds.add(rule.round);
    }
    const trial = [...(input.trials ?? [])].reverse().find(candidate => {
      if (!isObject(candidate)) return false;
      const rule = admittedRuleSchema.safeParse(candidate['what-counts-now']).data;
      return rule?.round === undefined || !leftOutRounds.has(rule.round);
    });
    if (!isObject(trial)) return {};
    const work = trial['trial-work'];
    const evaluated = isObject(work) ? work.evaluate : undefined;
    if (!isObject(evaluated)) return {};
    const selected = admittedRuleSchema.safeParse(trial['what-counts-now']);
    const kept = workspaceVersion.safeParse(evaluated.incumbent);
    if (!selected.success || !kept.success) return {};
    // A try of a continued round must beat the version that round began from, not the very first one.
    const first = input.trials?.[0];
    const beganFrom = kept.data.round === undefined || !isObject(first) ? undefined
      : admittedRuleSchema.safeParse(first['what-counts-now']).data?.previous?.incumbent?.readings;
    return selectForConfirmation(selected.data, kept.data, beganFrom ?? readings(input.baseline ?? [], 'baseline'));
  }
  if (input.phase === 'confirm' || input.phase === 'plan_confirmation_check') {
    const { conditions, repeats, incumbent, baseline, explicitlyChosen, measurementSource } = input.selection;
    const measurements = input.measurements ?? [];
    const observed = readings(measurements, 'confirm-measure');
    const resetFailure = measurements.find(row => isObject(row) && row.status === 'failed' && typeof row.reason === 'string');
    const resetReason = isObject(resetFailure) && typeof resetFailure.reason === 'string' ? resetFailure.reason : undefined;
    const ran = measurements.some(row => isObject(row) && isObject(row.results)
      && Object.hasOwn(row.results, 'confirm-measure-evidence'));
    const chosen = primaryReading(conditions, incumbent.readings);
    const revision = chosen?.source.revision;
    const matching = revision !== undefined && observed.every(item => item.source.revision === revision) ? observed : [];
    const priorTry = !explicitlyChosen && incumbent.round !== undefined
      ? readDisplacedTry((await readSibling('select-for-confirmation', 'action'))?.row, incumbent.round)
      : undefined;
    const reference = explicitlyChosen ? incumbent.readings : priorTry?.readings ?? baseline;
    const { request: plan, ruledOut } = checkPlan(conditions, matching, reference, repeats, !explicitlyChosen);
    if (input.phase === 'plan_confirmation_check') return plan && !resetReason ? { plan } : {};
    const verified = plan && !resetReason ? await readCheck(checkBlocks.confirmation) : undefined;
    const candidate = version(conditions, matching, verified ? [verified] : []);
    const comparison = compareWorkflowGoalCandidatesV1({
      conditions, baseline: version(conditions, reference),
      candidates: candidate ? [candidate] : [], repeat: { count: repeats },
    });
    const answer = comparison.candidates[0];
    const priorPasses = new Set(incumbent.verdict.conditions.filter(item => item.status === 'met').map(item => item.conditionId));
    const lostPriorPass = answer?.absolute.conditions.some(
      item => priorPasses.has(item.conditionId) && item.status === 'not_met');
    const earlierGuardFailed = conditions.some(condition => condition.mustStay && incumbent.verdict.conditions.some(
      item => item.conditionId === condition.id && item.status === 'not_met'));
    const status = resetReason || !answer ? 'not_known'
      : ruledOut || earlierGuardFailed || answer.reason === 'guard_failed' || lostPriorPass ? 'did_not_hold'
        : answer.comparison === 'not_comparable' ? 'not_known'
          : answer.comparison === 'better' || (explicitlyChosen && answer.comparison === 'tie') ? 'held' : 'did_not_hold';
    const retained = status === 'held' ? incumbent : status === 'did_not_hold' ? priorTry : undefined;
    const kept = retained && primaryReading(conditions, retained.readings);
    const source = kept?.source.revision && retained?.reportInvocation ? await readHeld(retained.reportInvocation) : undefined;
    const report = readBuildReturn(source?.row)?.report;
    const keptVersion: WorkflowExperimentKeepDecisionV1 = kept?.source.revision
      ? { status: 'kept', revision: kept.source.revision, invocation: kept.source.invocation }
      : { status: 'none' };
    return { status, keptVersion, measurementSource, ...(report ? { report } : {}),
      ...(keptVersion.status === 'kept' && explicitlyChosen ? { confirmationStatus: status } : {}),
      command: ran ? input.selection.command : null, ...(resetReason ? { reason: resetReason } : {}),
      chosen: chosen ?? null, reading: primaryReading(conditions, observed) ?? null,
      chosenReadings: incumbent.readings, readings: observed, comparison };
  }
  const { rule } = input;
  const old = rule.previous?.incumbent;
  const baseline = readings(input.baseline, 'baseline');
  const reference = old?.readings ?? baseline;
  const baselineRevision = primaryReading(rule.conditions, baseline)?.source.revision;
  // Use the original measurement contract even when a later try starts from a retained version.
  const measurementCheck = measurementBasisCheck(rule, baselineRevision);
  const questionFor = (revision: string | undefined) => revision === baselineRevision ? undefined : measurementCheck;
  const planCandidate = (observed: readonly WorkflowRevisionAddressedReadingV1[]) => checkPlan(rule.conditions, observed,
    reference, rule.repeats, true, [], questionFor(primaryReading(rule.conditions, observed)?.source.revision)).request;
  if (input.phase === 'plan_candidate_check') {
    const plan = planCandidate(candidateReadings(input).readings);
    return plan ? { plan } : {};
  }
  // Old saved Workflows still submit one build and its measurements to the round evaluator.
  const tried: Omit<z.infer<typeof settledCandidate>, 'refined'>[] = input.candidates === undefined
    ? [await settleCandidate(input.build, workflowExperimentCandidateBlocks.build,
      readings(input.measurements ?? [], 'measure'),
      planCandidate(readings(input.measurements ?? [], 'measure')) !== undefined)]
    : input.candidates.map(item => {
      const results = isObject(item) && isObject(item.results) ? item.results : undefined;
      const settled = settledCandidate.safeParse(results?.[workflowExperimentCandidateBlocks.settle]).data;
      if (settled) return settled;
      if (isObject(item) && item.status === 'failed' && typeof item.reason === 'string') {
        return { readings: [], lesson: `This version could not be settled (${item.reason}).` };
      }
      return { readings: [], lesson: 'The build produced no candidate.' };
    });
  const measurementBase = primaryReading(rule.conditions, readings(input.retained ?? [], 'retained'))?.source.revision ?? baselineRevision;
  const candidates = await Promise.all(tried.map(async record => {
    const candidate = version(rule.conditions, record.readings, record.check ? [record.check] : []);
    const revision = candidate?.expected.basis.revision;
    const refusal = revision === undefined ? undefined : await measurementRefusal(rule.measurementFiles,
      measurementBase, revision, readChangedPaths, questionFor(revision), record.check ? [record.check] : [],
      () => planCandidate(record.readings) !== undefined);
    return { record, candidate, refusal };
  }));
  const comparison = compareWorkflowGoalCandidatesV1({
    conditions: rule.conditions, baseline: version(rule.conditions, reference),
    measurementRefusals: new Map(candidates.flatMap(({ candidate, refusal }) => candidate && refusal ? [[candidate.id, refusal] as const] : [])),
    candidates: candidates.flatMap(({ candidate }) => candidate ? [candidate] : []), repeat: { count: rule.repeats },
  });
  const winner = comparison.candidates.find(item => comparison.bestCandidateIds.includes(item.id));
  const kept = winner && candidates.find(({ candidate }) => candidate?.id === winner.id)?.record;
  const reportInvocation = kept?.reportInvocation;
  const incumbent = winner && kept ? { readings: kept.readings, round: input.round, verdict: winner.absolute,
    ...(reportInvocation ? { reportInvocation } : {}) } : old;
  const best = incumbent && primaryReading(rule.conditions, incumbent.readings)?.source.invocation;
  const target = incumbent && rule.goodEnough ? version([rule.goodEnough], incumbent.readings) : undefined;
  const goodEnough = target && rule.goodEnough ? evaluateWorkflowGoalV1({ ...target, conditions: [rule.goodEnough] }).status === 'met' : false;
  const outcome = winner ? 'gain' : 'miss';
  // This marker resets the trailing count of the previous sequence even when this round misses.
  const strike = winner ? 'gain' : rule.differentBeginning ? 'different_beginning' : 'miss';
  const recent = [...(rule.previous?.recentLessons ?? []),
    ...candidates.map(({ record, refusal }) => refusal === 'measurement_changed'
      ? changedMeasurementLesson : refusal === 'measurement_unverified' ? unverifiedMeasurementLesson : record.lesson)];
  const previousSummary = rule.previous?.olderLessons;
  const summary = kept?.olderLessons?.trim()
    || candidates.map(({ record }) => record.olderLessons?.trim()).find(Boolean);
  const olderSummary = recent.length > 2
    ? summary || previousSummary || recent[recent.length - 3]
    : previousSummary;
  const olderLessons = olderSummary?.trim().split(/(?<=[.!?])\s/u, 1)[0] ?? '';
  const ideas = usableRanking(input.rankedIdeas) ?? rule.previous?.remainingIdeas;
  const builtIdeas = (input.candidates ?? []).flatMap(item => {
    if (!isObject(item) || !isObject(item.results)) return [];
    const name = build.safeParse(item.results[workflowExperimentCandidateBlocks.build]).data?.idea;
    return name === undefined ? [] : [name];
  });
  const removedIdeas = [
    ...(input.plannedVersions ?? []).map(planned => planned.idea),
    ...builtIdeas,
    ...(rule.dontTryAgain ?? []).map(note => note.tryName),
  ];
  const onlyTry = tried.length === 1 ? tried[0] : undefined;
  return {
    outcome, strike, goodEnough, comparison, readings: tried.flatMap(record => record.readings),
    ...(ideas === undefined ? {} : { remainingIdeas: withoutIdeas(ideas, removedIdeas) }),
    ...(onlyTry?.builderSessionId !== undefined && onlyTry.builderRunId !== undefined
      ? { builderSessionId: onlyTry.builderSessionId, builderRunId: onlyTry.builderRunId } : {}),
    ...(rule.versionsTriedBefore === undefined ? {} : { versionsTried: rule.versionsTriedBefore + tried.length }),
    ...(input.candidates === undefined ? {} : {
      guardUnresolved: comparison.candidates.some(item => item.reason === 'guard_unresolved'),
    }),
    ...(incumbent && best ? { incumbent, best, ...(incumbent.round === undefined ? {} : { bestRound: incumbent.round }) } : { best: null }),
    recentLessons: recent.slice(-2), olderLessons,
  };
}
