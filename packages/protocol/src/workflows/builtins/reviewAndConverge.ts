import type { WorkflowDefinitionV1, WorkflowActionLeafV1, WorkflowActionFieldBindingV1, WorkflowBlock } from '../workflowV1.js';
import { ReviewTryItPlanV1Schema, type ReviewTryItInputV1 } from '../../reviews/reviewTryItV1.js';
import { readReviewTryItStepPlacementV1, reviewTryItPlannerStepIdV1, reviewTryItSizeStepIdV1, reviewTryItSizesBlockIdV1, reviewTryItTargetsForSelectionV1 } from '../../reviews/reviewStart.js';
import { z } from '../../zodRuntimePolicy.js';
import type { WorkflowStep } from '../workflowV1.js';
import type { WorkflowCondition } from '../workflowReferenceV1.js';
import { isJsonObject, StrictJsonValueSchema, type JsonValue } from '../../json/strictJsonValue.js';
import { ScmComparisonSchema, type ScmComparison, type ScmComparisonSource } from '../../scm/comparison.js';
import { ScmComparisonCaptureInputSchema, type ScmComparisonCaptureInput } from '../../scm/diffSummary.js';
import { ReviewRoundBindingV1Schema, type ReviewRoundBindingV1 } from '../../reviews/reviewRoundAddressV1.js';
import { REVIEW_DOCUMENT_SENTENCE_GUIDANCE_V1, ReviewDocumentEditionV1Schema, type ReviewDocumentEditionV1, type ReviewDocumentSubjectV1 } from '../../reviews/reviewKindsV1.js';
import type { WorkflowAcceptedSnapshotV1 } from '../workflowDefinitionV1.js';
import { ReviewPreparedRoundV1Schema, type ReviewPreparedRoundV1 } from '../../reviews/reviewRoundActionsV1.js';
import { REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1, changeReviewReviewersV1, omitLegacyReviewCostFieldsV1, reviewReviewerIdForSelectionV1, reviewStepsForStartV1, ReviewWorkflowReviewerUpdateV1Schema, ReviewStartInputSchema, type ReviewStartInput } from '../../reviews/reviewStart.js';
import { ReviewStartNativeTerminalValueV1Schema } from '../../actions/specs/executionRunCompletion.js';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';
import { PluginJsonSchemaV2Schema } from '../../plugins/contributions/jsonSchema.js';
import { MENTION_KIND_V1, buildMentionRefForKindV1 } from '../../runtime/input/mentionRefV1.js';
import { formatInlineReferenceTokenV1 } from '../../runtime/input/inlineReferenceTokenV1.js';
import { INDEPENDENT_OPINION_INSTRUCTIONS_V1, REVIEW_FINDINGS_VERIFY_ONLY_INSTRUCTIONS_V1 } from '../../reviews/reviewFindingsApplyInputV1.js';
import { REVIEW_PREPARE_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { walkWorkflowBlocks } from '../workflowV1.js';
import { rewriteWorkflowBlockReferences } from '../workflowDefinitionEditV1.js';
import { buildReviewCorrectionStepV1 } from './implementReviewFindings.js';
import { document, input, literal, result } from './definitionParts.js';
import { readLeveledSettingStartValueV1, resolveLeveledSettingV1, type ManagedSessionDefaultsContext } from '../../teams/managedDefaults.js';
import { LEVELED_SETTINGS_V1 } from '../../teams/leveledSettingsV1.js';

export const REVIEW_WORKFLOW_AUTOMATIC_FIX_ROUNDS_INPUT_V1 = 'automaticFixRounds';
export const REVIEW_WORKFLOW_IMPROVE_EVALUATIONS_INPUT_V1 = 'improveEvaluations';
export { REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1 };

export const REVIEW_IMPROVE_DEFAULTS_DIAGNOSTIC = 'action.review.automatic_fix_rounds';

export function resolveReviewImproveFixRoundsV1(
  context: ManagedSessionDefaultsContext, requested?: number,
  sessionStartSetting?: import('../../sessions/creation/sessionStartProvenanceV1.js').SessionStartSettingsV1[string],
) {
  const decision = resolveLeveledSettingV1({ ...context, id: 'automaticFixRounds', sessionStartSetting,
    nearer: requested === undefined ? undefined : [{ source: 'request',
      settings: { automaticFixRounds: { maxRounds: requested === REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1 ? null : requested } } }],
  });
  const start = readLeveledSettingStartValueV1(decision, LEVELED_SETTINGS_V1.automaticFixRounds.defaultValue);
  return start.ok ? { ...start, rounds: start.value.maxRounds ?? REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1, lock: decision.lock } : start;
}

/** One initial Review (or settled replay seed), followed by the allowed correction cycles. */
export function reviewImproveEvaluationCountV1(input: Pick<ReviewStartInput, 'automaticFixRounds'>): number {
  return 1 + (input.automaticFixRounds ?? LEVELED_SETTINGS_V1.automaticFixRounds.defaultValue.maxRounds ?? REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1);
}

export const REVIEW_WORKFLOW_TRANSCRIPT_INPUT = 'transcriptInput';
// Workflow materialization already preserves the original request when compacting context.
const REVIEW_WORKFLOW_DOCUMENT_INPUT = 'request';

export type ReviewWorkflowDocumentV1 = Readonly<{
  subject: ReviewDocumentSubjectV1;
  edition: ReviewDocumentEditionV1;
}>;

/** An accepted Review-owned Workflow retains its authorized edition alongside the subject. */
export function readAdmittedReviewWorkflowDocumentV1(
  accepted: Pick<WorkflowAcceptedSnapshotV1, 'inputs' | 'origin'>,
): ReviewWorkflowDocumentV1 | undefined {
  if (!accepted.origin?.reviewRoundAdmitted) return undefined;
  const subject = ReviewStartInputSchema.safeParse(accepted.inputs.reviewInput).data?.subject;
  const edition = ReviewDocumentEditionV1Schema.safeParse(accepted.inputs[REVIEW_WORKFLOW_DOCUMENT_INPUT]).data;
  if (subject && edition?.ref.serverId && edition.ref.artifactId === subject.artifactId
    && edition.revision.bodyVersion === subject.bodyVersion) return { subject, edition };
}

let terminalSchema: ReturnType<typeof PluginJsonSchemaV2Schema.parse> | undefined;
function reviewTerminalSchema() {
  return terminalSchema ??= PluginJsonSchemaV2Schema.parse(zodSchemaToJsonSchemaObject(ReviewStartNativeTerminalValueV1Schema, { target: 'draft-7' }));
}

/** A reviewer leaf runs unless the prepared round left its roster slot out (single-reviewer retry). */
function reviewerLeafRunsWhenV1(reviewerId: string, levels = 1): WorkflowCondition {
  return { kind: 'not', condition: { kind: 'exists',
    value: result('prepare', ['skippedReviewers', reviewerId], { kind: 'outer', levels }) } };
}

/** True when every requested reviewer has a leaf that a retry can skip around; older graphs cannot. */
export function supportsReviewReviewerRetryV1(definition: WorkflowDefinitionV1, reviewerIds: readonly string[]): boolean {
  const retryable = new Set<string>();
  for (const block of walkWorkflowBlocks(definition.blocks)) {
    if (block.kind !== 'parallel') continue;
    for (const branch of block.branches) for (const leaf of branch.blocks) {
      if ((leaf.kind === 'action' || leaf.kind === 'step') && leaf.onlyWhen !== undefined) retryable.add(readReviewTryItStepPlacementV1(leaf.id)?.reviewerId ?? leaf.id);
    }
  }
  return reviewerIds.every(id => retryable.has(id));
}

function reviewWorkflowRequestsPaths(reviewInput: Readonly<Record<string, unknown>>): boolean {
  return [reviewInput.selectedPaths, reviewInput.selectedFiles].some(paths => Array.isArray(paths) && paths.length > 0);
}

/** An explicit selection follows the paths admitted by the same step that supplies the capture. */
export function bindReviewWorkflowPreparedScopeV1(definition: WorkflowDefinitionV1, reviewInput: JsonValue | undefined): WorkflowDefinitionV1 {
  if (!isJsonObject(reviewInput) || !reviewWorkflowRequestsPaths(reviewInput)) return definition;
  const prepareIds = new Set([...walkWorkflowBlocks(definition.blocks)].flatMap(block =>
    block.kind === 'action' && block.actionId === REVIEW_PREPARE_ROUND_ACTION_ID_V1 ? [block.id] : []));
  if (prepareIds.size === 0) return definition;
  const keep = <T>(value: T): T => value;
  const bind = (block: WorkflowBlock): WorkflowBlock => {
    if (block.kind === 'action' && block.actionId === REVIEW_START_ACTION_ID_V1) {
      const { comparisonId, selectedFiles: _oldFiles, ...input } = block.input;
      if (comparisonId?.kind === 'result' && prepareIds.has(comparisonId.producer.blockId)
        && comparisonId.path?.length === 1 && comparisonId.path[0] === 'comparisonId') {
        return { ...block, input: { ...input, comparisonId,
          selectedPaths: { ...comparisonId, path: ['scmReviewScope', 'selectedPaths'] },
        } };
      }
    }
    return rewriteWorkflowBlockReferences(block, { reference: keep, producer: keep, inputName: keep, child: bind });
  };
  return { ...definition, blocks: definition.blocks.map(bind) };
}

let tryItPlanSchema: ReturnType<typeof PluginJsonSchemaV2Schema.parse> | undefined;

function splitReviewTryItSteps(
  step: WorkflowStep, tryIt: ReviewTryItInputV1, instructions: string, fromHabit: boolean,
): WorkflowBlock[] {
  const reviewerId = step.id;
  const plannerId = reviewTryItPlannerStepIdV1(reviewerId);
  const retryAvailable = (levels: number): WorkflowCondition => ({ kind: 'exists',
    value: result('prepare', ['tryItRetry', reviewerId], { kind: 'outer', levels }) });
  const planAvailable: WorkflowCondition = { kind: 'exists',
    value: result(plannerId, ['expectations'], { kind: 'outer', levels: 1 }) };
  const plannerRequired = !tryIt.chosenFeatures?.length;
  const sizeScope = { kind: 'outer', levels: 2 } as const;
  const planner: WorkflowStep = {
    kind: 'step', id: plannerId, name: 'Plan what to try', execution: step.execution,
    onlyWhen: { kind: 'all', conditions: [reviewerLeafRunsWhenV1(reviewerId),
      { kind: 'not', condition: retryAvailable(1) }] },
    onFailure: { then: 'continue' },
    document: document(`${instructions}

Plan the expectations this tester will try at every size. When the Focus does not name specific checks, choose the features this change touches. Return the same scenario, row and step IDs that each size should report. Use descriptive titles. Do not open the Browser or ask for sign-in details.`),
    input: [result('prepare', [], { kind: 'outer', levels: 1 }),
      literal({ kind: 'review_session.v1', reviewerId, planTryIt: true,
        ...(fromHabit || tryIt.exploreApp ? { chooseFeatures: true } : {}) }), ...step.input.slice(2)],
    result: { kind: 'json', schema: tryItPlanSchema ??= PluginJsonSchemaV2Schema.parse(
      zodSchemaToJsonSchemaObject(z.union([ReviewTryItPlanV1Schema, ReviewStartNativeTerminalValueV1Schema]), { target: 'draft-7' })) },
  };
  return [
    ...(plannerRequired ? [planner] : []),
    { kind: 'parallel', id: reviewTryItSizesBlockIdV1(reviewerId), name: 'Try the selected sizes', failurePolicy: 'collect_outcomes',
      branches: tryIt.targets.map((target, index) => {
        const id = reviewTryItSizeStepIdV1(reviewerId, index);
        const child: WorkflowStep = {
          ...step, id, name: `${step.name} · ${target.label ?? target.targetId}`,
          onlyWhen: { kind: 'all', conditions: [
            reviewerLeafRunsWhenV1(reviewerId, 2), reviewerLeafRunsWhenV1(id, 2),
            ...(plannerRequired ? [{ kind: 'any' as const, conditions: [retryAvailable(2), planAvailable] }] : []),
          ] },
          onFailure: { then: 'continue' },
          reviewVerification: result('prepare', ['reviewRound'], sizeScope),
          input: [result('prepare', [], sizeScope), literal(StrictJsonValueSchema.parse({
            kind: 'review_session.v1', reviewerId, targetId: target.targetId, tryIt: { ...tryIt, targets: [target] },
          })), ...(plannerRequired ? [{ ...result(plannerId, [], { kind: 'outer', levels: 1 }), optional: true as const, preserveInPrompt: true as const }] : []),
          ...step.input.slice(2).map(value => value.kind === 'result' && value.producer.scope.kind === 'outer'
            ? { ...value, producer: { ...value.producer, scope: sizeScope } } : value)],
        };
        return { id: `branch-${id}`, blocks: [child] };
      }),
    },
  ];
}

/** One admitted pass; the Review record and aggregate owners decide coverage and attention. */
export function buildReviewStepsWorkflowV1(inputToSave: ReviewStartInput, reviewRound: ReviewRoundBindingV1,
  comparison?: ScmComparison, comparisonCapture?: ScmComparisonCaptureInput, transcriptInput?: string,
  /** What the Review reads; a reviewer Session is titled after it, beside the person's other Sessions. */
  title?: string, edition?: string | ReviewDocumentEditionV1, initialSkippedReviewers?: NonNullable<ReviewPreparedRoundV1['skippedReviewers']>,
): Readonly<{ definition: WorkflowDefinitionV1; inputs: Record<string, JsonValue>; correctionStepIds?: readonly string[] }> {
  const reviewInput = omitLegacyReviewCostFieldsV1(inputToSave);
  const documentEdition = edition === undefined ? undefined : StrictJsonValueSchema.parse(edition);
  const legacyDocumentEdition = typeof edition === 'string';
  const inputs: Record<string, JsonValue> = {
    reviewInput: StrictJsonValueSchema.parse(reviewInput), reviewRound,
    previousRoundContext: null,
    ...(initialSkippedReviewers ? { initialSkippedReviewers } : {}),
    ...(transcriptInput ? { [REVIEW_WORKFLOW_TRANSCRIPT_INPUT]: transcriptInput } : {}),
    ...(documentEdition ? { [REVIEW_WORKFLOW_DOCUMENT_INPUT]: documentEdition } : {}),
    ...(comparison ? { comparison: StrictJsonValueSchema.parse(comparison) } : {}),
    ...(comparisonCapture ? { comparisonCapture: StrictJsonValueSchema.parse(comparisonCapture) } : {}),
  };
  const declarations: WorkflowDefinitionV1['inputs'][number][] = [
    { name: 'reviewInput', valueType: 'json', required: true },
    { name: 'reviewRound', valueType: 'json', required: true },
    { name: 'previousRoundContext', valueType: 'json', required: false, default: null },
    ...(initialSkippedReviewers ? [{ name: 'initialSkippedReviewers', valueType: 'json' as const, required: false }] : []),
    ...(transcriptInput ? [{ name: REVIEW_WORKFLOW_TRANSCRIPT_INPUT, valueType: 'string' as const, required: true }] : []),
    ...(documentEdition ? [{ name: REVIEW_WORKFLOW_DOCUMENT_INPUT,
      valueType: legacyDocumentEdition ? 'string' as const : 'json' as const, required: true }] : []),
    ...(comparison ? [{ name: 'comparison', valueType: 'json' as const, required: true }] : []),
    ...(comparisonCapture ? [{ name: 'comparisonCapture', valueType: 'json' as const, required: true }] : []),
  ];
  const blocks: WorkflowBlock[] = [{ kind: 'action', id: 'prepare', name: 'Prepare the Review round', actionId: 'review.prepare_round', input: {
    reviewInput: input('reviewInput'), reviewRound: input('reviewRound'), previousRoundContext: input('previousRoundContext'),
    ...(initialSkippedReviewers ? { initialSkippedReviewers: input('initialSkippedReviewers') } : {}),
    ...(comparison ? { comparison: input('comparison') } : {}),
    ...(comparisonCapture ? { comparisonCapture: input('comparisonCapture') } : {}),
  } }];
  const stages = reviewStepsForStartV1(reviewInput);
  const stageIds: string[] = [];
  // Reviewer Sessions are listed side by side, so several with one name are numbered among themselves.
  const sessionName = (stage: Readonly<{ kind?: string }>) => stage.kind === 'try' ? 'Try the app' : title ? `Review: ${title}` : 'Review';
  const sessionNames = stages.flatMap(stage => stage.reviewers.flatMap(reviewer =>
    reviewer.kind === 'person' || reviewer.kind === 'engine' ? [] : [sessionName(stage)]));
  const namedSessions = new Map<string, number>();
  const nextSessionName = (stage: Readonly<{ kind?: string }>) => {
    const name = sessionName(stage);
    const position = (namedSessions.get(name) ?? 0) + 1;
    namedSessions.set(name, position);
    return sessionNames.filter(other => other === name).length > 1 ? `${name} · ${position}` : name;
  };
  const { reviewers: _reviewers, steps: _steps, habitTryIt: _habitTryIt, then: _then, automaticFixRounds: _rounds, reviewRound: _round,
    reviewReviewerId: _reviewerId, reviewRetryFromRunId: _retryRunId,
    reviewRoundSettlement: _settlement, sessionId: _sessionId, outputs, narrator, ...sharedInput } = reviewInput;
  // A single Agent walks through its own findings. Several share one walkthrough after the last of them has finished.
  const sharesWalkthrough = outputs?.includes('walkthrough') === true && Boolean(comparison || reviewInput.comparisonId)
    && stages.flatMap(stage => stage.reviewers).filter(reviewer => reviewer.kind === 'engine').length > 1;
  const leafInput = { ...sharedInput, ...(sharesWalkthrough ? {} : { outputs, narrator }) };
  stages.forEach((stage, stepIndex) => {
    const stageId = `step-${stepIndex + 1}`;
    const prepared = result('prepare', [], { kind: 'outer', levels: 1 });
    const round = result('prepare', ['reviewRound'], { kind: 'outer', levels: 1 });
    const legacyDocumentInput = legacyDocumentEdition ? [input(REVIEW_WORKFLOW_DOCUMENT_INPUT)] : [];
    const sessionDocumentInput = documentEdition && !legacyDocumentEdition
      ? [input(REVIEW_WORKFLOW_DOCUMENT_INPUT, ['title']), input(REVIEW_WORKFLOW_DOCUMENT_INPUT, ['markdown'])]
      : legacyDocumentInput;
    const previous = stepIndex > 0 ? [result(`step-${stepIndex}-result`, [], { kind: 'outer', levels: 1 })] : [];
    const ownOpinionFirst = stage.reviewers.length > 1 ? `\n${INDEPENDENT_OPINION_INSTRUCTIONS_V1}` : '';
    const baseInstructions = stage.kind === 'try' ? stage.instructions : stage.kind === 'verify'
      ? `${REVIEW_FINDINGS_VERIFY_ONLY_INSTRUCTIONS_V1}\nRead this Review's canonical finding pages with reviews.comments.list and follow the cursor when more findings are needed.\n${stage.instructions}${ownOpinionFirst}`
      : `${stage.instructions}\nReview read-only. Return structured findings, including a complete empty result when no defects are found.`
        + (documentEdition ? '' : ' When the prepared Review lists files to review, review only those; its other files are supporting context, not an expansion of the selected change.')
        + ownOpinionFirst;
    const checkers = stage.reviewers.filter(reviewer => reviewer.kind !== 'person').length;
    const sharesFindings = stage.kind === 'verify' && 'shareFindings' in stage && stage.shareFindings === true && checkers > 1;
    let checkerIndex = 0;
    const branches = stage.reviewers.flatMap<Extract<WorkflowBlock, { kind: 'parallel' }>['branches'][number]>((reviewer, reviewerIndex) => {
        if (reviewer.kind === 'person') return [];
        const share = { index: checkerIndex++, count: checkers };
        const instructions = sharesFindings
          ? `${baseInstructions}
Pass checkerShare: ${JSON.stringify(share)} on every reviews.comments.list request. Check only findings from this share. Continue even when a page is empty if it has a cursor.`
          : baseInstructions;
        const transcript = reviewer.includeSessionTranscript && transcriptInput ? [input(REVIEW_WORKFLOW_TRANSCRIPT_INPUT)] : [];
        const reviewerId = reviewReviewerIdForSelectionV1(reviewerIndex, stepIndex);
        const onlyWhen = reviewerLeafRunsWhenV1(reviewerId);
        const verification = stage.kind === 'verify' ? { reviewVerification: round } : {};
        if (reviewer.kind === 'engine') {
          const { includeSessionTranscript: _transcript, ...participant } = reviewer;
          // Native Workflow reviewers run in the admitted workspace. The source
          // Session stays in round preparation and Apply, not their Run target.
          // Current native reviewers render the held edition with their Review prompt owner.
          const values = [prepared, ...legacyDocumentInput, ...previous, ...transcript];
          const labels = ['Prepared Review', ...legacyDocumentInput.map(() => 'Saved Document edition'),
            ...previous.map(() => 'Previous step'), ...transcript.map(() => 'Session transcript')];
          const references = labels.map((label, index) => {
            const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, String(index));
            return { kind: MENTION_KIND_V1.workflowInput, ref, label, token: formatInlineReferenceTokenV1({ ref, label }) };
          });
          const bindings: Record<string, WorkflowActionFieldBindingV1> = Object.fromEntries(Object.entries(leafInput)
            .filter(([, value]) => value !== undefined).map(([key, value]) => [key, literal(StrictJsonValueSchema.parse(value))]));
          return [{ id: `branch-${reviewerId}`, blocks: [{ kind: 'action' as const, id: reviewerId, name: 'Run the selected reviewer', actionId: 'review.start', onlyWhen,
            ...verification,
            ...(reviewer.roleId ? { execution: { roleId: reviewer.roleId } } : {}),
            input: { ...bindings, target: literal({ kind: 'detached' }), reviewers: literal([StrictJsonValueSchema.parse(participant)]),
              instructions: { kind: 'text' as const,
                document: { text: `${instructions}\n\n${references.map(reference => reference.token).join('\n\n')}`, references },
                input: values },
              permissionMode: literal('read_only'),
              reviewRound: round, reviewReviewerId: literal(reviewerId), reviewRoundSettlement: literal('workflow'),
              reviewRetryFromRunId: result('prepare', ['retryFromRuns', reviewerId], { kind: 'outer', levels: 1 }),
              ...(comparison || reviewInput.comparisonId
                ? { comparisonId: result('prepare', ['comparisonId'], { kind: 'outer', levels: 1 }) } : {}),
            } }] }];
        }
        const { includeSessionTranscript: _transcript, targetIds, ...participant } = reviewer;
        const tryIt = stage.kind === 'try' && stage.tryIt.app ? { ...stage.tryIt, app: stage.tryIt.app,
          targets: reviewTryItTargetsForSelectionV1(stage.tryIt.targets, targetIds),
        } : undefined;
        const participantName = `reviewer_${stepIndex + 1}_${reviewerIndex + 1}`;
        inputs[participantName] = StrictJsonValueSchema.parse(reviewer.kind === 'model'
          ? { ...participant, launch: { ...reviewer.launch, permissionMode: 'read-only' } } : participant);
        declarations.push({ name: participantName, valueType: 'json', required: true, inputType: { hostType: 'agentParticipant' } });
        const step: WorkflowStep = { kind: 'step', id: reviewerId, name: nextSessionName(stage), onlyWhen,
          ...(tryIt ? { reviewVerification: round } : verification),
          document: document(documentEdition && !legacyDocumentEdition
            ? `${instructions}\n${REVIEW_DOCUMENT_SENTENCE_GUIDANCE_V1}` : instructions),
          execution: { participant: { kind: 'input' as const, name: participantName }, permissionMode: 'read-only' as const },
          input: [prepared, literal({ kind: 'review_session.v1', reviewerId,
            ...(tryIt ? { tryIt, ...(reviewInput.habitTryIt ? { chooseFeatures: true } : {}) } : {}),
          }), ...sessionDocumentInput, ...previous, ...transcript], result: { kind: 'json', schema: reviewTerminalSchema() },
        };
        const split = reviewer.kind === 'model' && tryIt && tryIt.targets.length > 1;
        return [{ id: `branch-${reviewerId}`, blocks: split
          ? splitReviewTryItSteps(step, tryIt, instructions, Boolean(reviewInput.habitTryIt)) : [step] }];
      });
    if (branches.length > 0) {
      stageIds.push(stageId);
      blocks.push({ kind: 'parallel', id: stageId, name: stage.kind === 'try' ? 'Try the app' : stage.kind === 'verify' ? 'Double-check the findings' : documentEdition ? 'Review the Document' : 'Review the code',
        failurePolicy: 'collect_outcomes', branches });
    }
    if (stepIndex < stages.length - 1) blocks.push({ kind: 'action', id: `${stageId}-result`, name: 'Read the persisted Review result',
      actionId: 'review.get', input: { reviewId: result('prepare', ['reviewRound', 'reviewId']) } });
  });
  blocks.push({ kind: 'action', id: 'settle', name: 'Settle the Review coverage', actionId: 'review.settle_round', input: {
    reviewRound: result('prepare', ['reviewRound']), reviewerResults: { kind: 'list', items: stageIds.map(id => result(id)) },
  } });
  if (sharesWalkthrough) blocks.push({ kind: 'action', id: 'walkthrough', name: 'Walk through the review', actionId: 'review.walkthrough',
    onlyWhen: { kind: 'exists', value: result('settle', ['reviewRunIds']) },
    // The findings are saved already; a missing walkthrough takes nothing from them.
    onFailure: { then: 'continue' },
    input: { target: literal({ kind: 'detached' }), runId: result('settle', ['reviewRunIds', 0]), reviewRunIds: result('settle', ['reviewRunIds']),
      comparisonId: result('prepare', ['comparisonId']), ...(narrator ? { narrator: literal(narrator) } : {}) } });
  if (reviewInput.then === 'improve') {
    const evaluations = REVIEW_WORKFLOW_IMPROVE_EVALUATIONS_INPUT_V1;
    declarations.push({ name: evaluations, valueType: 'number', required: true });
    inputs[evaluations] = reviewImproveEvaluationCountV1(reviewInput);
    const loopId = 'improve';
    const correctionId = 'fix-group';
    const previous = { kind: 'previous_iteration', loopBlockId: loopId } as const;
    const groups = result('findings', ['groups'], previous);
    const [prepare, ...pass] = blocks;
    if (prepare?.kind !== 'action') throw new Error('Review round preparation must be an Action');
    const hasComparison = { kind: 'exists', value: result('prepare', ['comparisonId']) } as const;
    const improve: WorkflowBlock = {
      kind: 'loop', id: loopId, name: 'Improve',
      repetition: {
        kind: 'evaluate', history: 'none', maxIterations: { kind: 'input', name: evaluations },
        evaluator: { kind: 'action', id: 'findings', name: 'Decide whether to fix confirmed findings', actionId: 'review.apply',
          input: { reviewId: result('prepare', ['reviewRound', 'reviewId']),
            roundOrdinal: result('prepare', ['reviewRound', 'roundOrdinal']), destination: literal('improve'),
            workUnchanged: { ...result('prepare', ['unchanged']), optional: true },
            correctionCommentIds: { ...result('findings', ['correctionCommentIds'], previous), optional: true },
            retryReviewers: { kind: 'input', name: 'previousRoundContext', path: ['reviewerIds'] } },
        },
      },
      body: [
        { kind: 'loop', id: 'groups', name: 'For each group of findings', onlyWhen: { kind: 'exists', value: groups },
          repetition: { kind: 'items', items: groups, execution: 'sequential', failurePolicy: 'fail_stop' },
          body: [buildReviewCorrectionStepV1(correctionId, { kind: 'item', field: 'value', path: ['prompt'] })] },
        { ...prepare, input: { ...prepare.input, previousCorrection: { ...result('prepare', ['reviewRound'], previous), optional: true } } },
        ...pass.map(block => {
          if (block.kind !== 'action' && block.kind !== 'parallel') throw new Error('Invalid Review pass block');
          return { ...block, onlyWhen: block.onlyWhen === undefined ? hasComparison
            : { kind: 'all' as const, conditions: [hasComparison, block.onlyWhen] } };
        }),
      ],
    };
    return { definition: { version: 1, defaults: {}, inputs: declarations, blocks: [improve], finalOutput: result(loopId, ['outcome']) },
      inputs, correctionStepIds: [correctionId] };
  }
  if (reviewInput.then === 'fix') blocks.push({ kind: 'action', id: 'review-result', name: 'Read the persisted Review result', actionId: 'review.get',
    input: { reviewId: result('prepare', ['reviewRound', 'reviewId']) } });
  if (reviewInput.then === 'fix') blocks.push({ kind: 'action', id: 'fix', name: 'Fix accepted findings once', actionId: 'review.apply',
    onlyWhen: { kind: 'all', conditions: [
      { kind: 'compare', operator: 'gt', left: result('review-result', ['review', 'counts', 'total']), right: literal(0) },
      { kind: 'compare', operator: 'neq', left: result('review-result', ['review', 'state']), right: literal('cancelled') },
    ] },
    input: {
      reviewId: result('prepare', ['reviewRound', 'reviewId']),
      sessionId: reviewInput.sessionId ? literal(reviewInput.sessionId) : { kind: 'origin_session_id' },
      skipIfNoAcceptedFindings: literal(true),
    } });
  return { definition: { version: 1, defaults: {}, inputs: declarations, blocks, finalOutput: result(reviewInput.then === 'fix' ? 'review-result' : 'settle') }, inputs };
}

/** Rebuild the Review's accepted program when a round changes its Document edition or reviewers. */
export function rebuildReviewStepsWorkflowV1(accepted: Pick<WorkflowAcceptedSnapshotV1, 'inputs' | 'origin'> & Readonly<{ title?: string }>,
  changes?: Readonly<Record<string, JsonValue>>, document?: Readonly<{ subject: ReviewDocumentSubjectV1; edition: ReviewDocumentEditionV1 }>,
): ReturnType<typeof buildReviewStepsWorkflowV1> | null {
  const { reviewInput, reviewRound, comparison, comparisonCapture, initialSkippedReviewers,
    [REVIEW_WORKFLOW_TRANSCRIPT_INPUT]: transcriptInput, [REVIEW_WORKFLOW_DOCUMENT_INPUT]: documentEdition } = accepted.inputs;
  const review = ReviewStartInputSchema.safeParse(reviewInput);
  const round = ReviewRoundBindingV1Schema.safeParse(reviewRound);
  if (!review.success || !round.success) return null;
  const changed = changes ? changeReviewReviewersV1(review.data, Object.fromEntries(Object.entries(changes)
    .map(([id, value]) => [id, ReviewWorkflowReviewerUpdateV1Schema.parse(value)]))) : review.data;
  return changed && buildReviewStepsWorkflowV1(document ? { ...changed, subject: document.subject } : changed, round.data,
    comparison === undefined ? undefined : ScmComparisonSchema.parse(comparison),
    comparisonCapture === undefined ? undefined : ScmComparisonCaptureInputSchema.parse(comparisonCapture),
    typeof transcriptInput === 'string' ? transcriptInput : undefined, accepted.title,
    document?.edition ?? (typeof documentEdition === 'string' ? documentEdition : readAdmittedReviewWorkflowDocumentV1(accepted)?.edition),
    ReviewPreparedRoundV1Schema.shape.skippedReviewers.safeParse(initialSkippedReviewers).data);
}

const starterReferences = ['Reviewers', 'Review instructions'].map((label, index) => {
  const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, String(index));
  return { kind: MENTION_KIND_V1.workflowInput, ref, label, token: formatInlineReferenceTokenV1({ ref, label }) };
});

function startReview(path: 'review' | 'review-steps' | 'review-habit'): WorkflowActionLeafV1 {
  return { kind: 'action', id: path, name: 'Review the changes', actionId: 'review.start', input: {
    sessionId: { kind: 'input', name: 'reviewSession', path: ['sessionId'] },
    reviewers: input('reviewers'), instructions: input('focus'), then: input('then'),
    automaticFixRounds: input(REVIEW_WORKFLOW_AUTOMATIC_FIX_ROUNDS_INPUT_V1),
    ...(path === 'review-habit' ? {
      habitTryIt: { kind: 'object', fields: { testers: input('testers'), tryIt: input('tryIt') } },
    } : {
      steps: path === 'review-steps' ? input('steps') : { kind: 'text', document: {
        text: `[{"kind":"review","reviewers":${starterReferences[0]!.token},"instructions":${starterReferences[1]!.token}}]`,
        references: starterReferences,
      }, input: [input('reviewers'), input('focus')] },
    }),
  } };
}

export const REVIEW_AND_CONVERGE_BUILTIN_ID = 'builtin:review-and-converge';

/** Freeze the admitted turn as the comparison for the built-in Review. */
export function bindReviewWorkflowTurnScopeV1(
  definition: WorkflowDefinitionV1,
  turn: Readonly<{ sessionId: string; turnId: string }>,
): WorkflowDefinitionV1 {
  const source: ScmComparisonSource = { kind: 'turnCheckpoint', ...turn, evidenceMode: 'reconciled' };
  const keep = <T>(value: T): T => value;
  const bind = (block: WorkflowBlock): WorkflowBlock => {
    if (block.kind === 'action' && block.actionId === REVIEW_START_ACTION_ID_V1 && !block.input.source) {
      return { ...block, input: { ...block.input, source: literal(source) } };
    }
    return rewriteWorkflowBlockReferences(block, { reference: keep, producer: keep, inputName: keep, child: bind });
  };
  return { ...definition, blocks: definition.blocks.map(bind) };
}

const hasHabitTesters: WorkflowCondition = { kind: 'exists', value: input('testers') };

/** Dispatch the chosen Review behavior through the Review Action. */
export const REVIEW_AND_CONVERGE_WORKFLOW_V1: WorkflowDefinitionV1 = {
  version: 1, defaults: {},
  inputs: [
    { name: 'reviewSession', presentation: { title: { key: 'workflows.builtins.reviewAndConverge.inputs.reviewSession', fallback: 'Session to review' } }, valueType: 'json', required: true, inputType: { hostType: 'session' }, defaultFrom: 'origin_session' },
    { name: 'reviewers', valueType: 'json', required: true, optionsSourceId: 'review.engines.available' },
    { name: 'steps', valueType: 'json', required: false },
    { name: 'testers', valueType: 'json', required: false },
    { name: 'tryIt', valueType: 'json', required: false },
    { name: 'then', presentation: {
      title: { key: 'workflows.builtins.reviewAndConverge.inputs.then', fallback: 'After the review' },
      optionLabels: {
        report: { key: 'workflows.builtins.reviewAndConverge.inputs.thenReport', fallback: 'Report findings' },
        fix: { key: 'workflows.builtins.reviewAndConverge.inputs.thenFix', fallback: 'Fix accepted findings' },
        improve: { key: 'workflows.builtins.reviewAndConverge.inputs.thenImprove', fallback: 'Fix confirmed issues and review again' },
      },
    }, valueType: 'string', required: false, default: 'report', enum: ['report', 'fix', 'improve'] },
    { name: REVIEW_WORKFLOW_AUTOMATIC_FIX_ROUNDS_INPUT_V1, presentation: { title: { key: 'workflows.builtins.reviewAndConverge.inputs.automaticFixRounds', fallback: 'How many times to fix and review again' } }, valueType: 'number', required: false },
    { name: 'focus', presentation: { title: { key: 'workflows.builtins.reviewAndConverge.inputs.focus', fallback: 'What to focus on' } }, valueType: 'string', required: false, default: 'Review the changes made in this session.' },
  ],
  blocks: [{ kind: 'if', id: 'review-composition', name: 'Run the selected Review steps',
    when: { kind: 'exists', value: input('steps') }, then: [startReview('review-steps')],
    otherwise: [
      { ...startReview('review'), onlyWhen: { kind: 'not', condition: hasHabitTesters } },
      { ...startReview('review-habit'), onlyWhen: hasHabitTesters },
    ],
  }],
  finalOutput: result('review-composition'),
};
