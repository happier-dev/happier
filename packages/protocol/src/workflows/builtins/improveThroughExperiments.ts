import { z } from '../../zodRuntimePolicy.js';
import type { JsonValue } from '../../json/strictJsonValue.js';
import { PluginJsonSchemaV2Schema } from '../../plugins/contributions/jsonSchema.js';
import { rewriteWorkflowBlockReferences } from '../workflowDefinitionEditV1.js';
import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from '../workflowEffectActionIdsV1.js';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN, WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from '../workflowStarterOriginV1.js';
import {
  WORKFLOW_EXPERIMENT_CHECK_INSTRUCTIONS, WORKFLOW_EXPERIMENT_RANK_IDEAS_BLOCK_V1 as rankIdeas,
  WorkflowExperimentIdeaCollectionV1Schema,
  workflowExperimentCandidateBlocks, workflowExperimentCheckBlocks,
} from '../workflowExperimentV1.js';
import type { WorkflowDefinitionV1, WorkflowActionLeafV1, WorkflowBlock } from '../workflowV1.js';
import type { WorkflowCondition, WorkflowValueReference } from '../workflowReferenceV1.js';
import { WORKFLOW_READING_RESULT_FIELD_V1 } from '../workflowReportDeclarationV1.js';
import { document, input, literal, result } from './definitionParts.js';

import { experimentCommandStepsV1 } from './experimentCommandBindingsV1.js';
export { readSavedExperimentCommandsV1 } from './experimentCommandBindingsV1.js';

import { finishVisitorExperimentV1, visitorExperimentRoundsV1, workflowVisitorRequestedV1 } from './visitorExperimentRound.js';

export const IMPROVE_THROUGH_EXPERIMENTS_BUILTIN_ID = IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN;

const visitorExperiment = 'visitor-experiment';
const trialWork = 'trial-work';
const evaluation = (path: (string | number)[] = []) => result(trialWork, ['evaluate', ...path]);
const previous = { kind: 'previous_iteration', loopBlockId: 'trials' } as const;
const optional = (value: ReturnType<typeof result>) => ({ ...value, optional: true as const });
const equals = (left: WorkflowValueReference, right: string | boolean): WorkflowCondition =>
  ({ kind: 'compare', operator: 'eq', left, right: literal(right) });
const misses: Extract<WorkflowValueReference, { kind: 'loop_trailing_count' }> = {
  kind: 'loop_trailing_count',
  producer: evaluation().producer,
  path: ['evaluate', 'strike'],
  equals: 'miss',
};
const item = (...path: string[]): WorkflowValueReference => ({ kind: 'item', field: 'value', path });
const outer = (levels: number) => ({ kind: 'outer', levels }) as const;
const actionId = WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1;
const original = { kind: 'new_worktree', source: { kind: 'original' } } as const;
const sampleFields = {
  HAPPIER_EXPERIMENT_MEASURE: item('measure'),
  HAPPIER_EXPERIMENT_SUBJECT: item('subject'),
  HAPPIER_EXPERIMENT_UNIT: item('unit'),
};
const measure = (
  id: string, name: string, command: WorkflowValueReference,
  workspace: NonNullable<WorkflowActionLeafV1['execution']>['workspace'],
  options: { confirmationSource?: 'agreed' | 'independent'; stdin?: WorkflowValueReference } = {},
): WorkflowActionLeafV1 => ({
  kind: 'action', id, name, actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1, execution: { workspace },
  report: { kind: 'reading' },
  input: {
    command,
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    env: { kind: 'object', fields: { ...sampleFields, HAPPIER_EXPERIMENT_MEASUREMENT: command,
      ...(options.confirmationSource ? { HAPPIER_EXPERIMENT_RESET: input('confirmationReset'),
        HAPPIER_EXPERIMENT_SOURCE: literal(options.confirmationSource) } : {}) } },
  },
  onFailure: { then: 'continue' },
});
const sample = (id: string, sources: readonly string[]): WorkflowActionLeafV1 => ({
  kind: 'action', id: `${id}-evidence`, name: 'Keep the reported reading', actionId,
  input: { phase: literal('sample'), ...Object.fromEntries(sources.map((source, index) =>
    [`reading${index + 1}`, optional(result(source, [WORKFLOW_READING_RESULT_FIELD_V1]))])) },
});
const repeat = (id: string, name: string, items: WorkflowValueReference, body: WorkflowBlock[]): Extract<WorkflowBlock, { kind: 'loop' }> => ({
  kind: 'loop', id, name, repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'collect_outcomes', items },
  body,
});
const repeatMeasure = (id: string, name: string, items: WorkflowValueReference, leaf: WorkflowActionLeafV1) =>
  repeat(id, name, items, [leaf, sample(leaf.id, [leaf.id])]);

const confirmWorkspace = { ...original, baseRevision: result('select-for-confirmation', ['revision'], outer(1)) };
const confirmationCommand = input('confirmation');
const resetCommand = input('confirmationReset');
const noReset = equals(resetCommand, '');
const agreed = equals(confirmationCommand, '');
const not = (condition: WorkflowCondition): WorkflowCondition => ({ kind: 'not', condition });
const confirmationMeasurements = [
  { id: 'confirm-measure', reset: false, independent: false },
  { id: 'confirm-independent', reset: false, independent: true },
  { id: 'confirm-after-reset', reset: true, independent: false },
  { id: 'confirm-independent-after-reset', reset: true, independent: true },
].map(({ id, reset, independent }): WorkflowActionLeafV1 => ({
  ...measure(id, 'Measure the chosen version again', independent ? confirmationCommand : input('measurement'),
    reset ? { kind: 'from_step', producer: result('confirm-reset').producer } : confirmWorkspace,
    { confirmationSource: independent ? 'independent' : 'agreed' }),
  onlyWhen: { kind: 'all', conditions: [reset ? not(noReset) : noReset, independent ? not(agreed) : agreed] },
}));
const exists = (value: WorkflowValueReference): WorkflowCondition => ({ kind: 'exists', value });
const check = (id: string, request: WorkflowValueReference, revision: ReturnType<typeof result>): WorkflowBlock => ({
  kind: 'step', id, name: 'Check what must stay', onlyWhen: exists(request),
  document: document(WORKFLOW_EXPERIMENT_CHECK_INSTRUCTIONS),
  execution: { roleId: 'second_opinion', workspace: { ...original, baseRevision: revision }, executionTarget: { kind: 'detached_run' },
    conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
  input: [request], onFailure: { then: 'continue' },
  result: { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['answers'],
    properties: { answers: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: ['conditionId', 'status', 'reason'], properties: {
        conditionId: { type: 'string' }, status: { type: 'string', enum: ['met', 'not_met', 'not_known'] },
        reason: { type: 'string' },
      } } } } } },
});
const recipe = {
  objective: input('objective'), conditions: input('conditions'), measurement: input('measurement'),
  confirmation: input('confirmation'), confirmationReset: input('confirmationReset'), measurementFiles: input('measurementFiles'),
  goodEnough: input('goodEnough'), aimFor: input('aimFor'),
  boldness: input('boldness'), repeats: input('repeats'), strikes: input('strikes'), note: input('note'),
};
const comparing = equals(input('mode'), 'compare');
const improving = not(comparing);
const hasBaseline = equals(result('read-baseline', ['hasValue']), true);
const hasRetainedBasis = exists(input(WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1, ['continuation']));
const prepareBaseline: WorkflowCondition = { kind: 'any', conditions: [improving, hasRetainedBasis] };
const canCompare: WorkflowCondition = { kind: 'all', conditions: [comparing,
  { kind: 'any', conditions: [not(hasRetainedBasis), hasBaseline] }] };
const keepVersion = input('keepVersion');
const comparedInputs = { conditions: result('compare-rule', ['conditions']), repeats: result('compare-rule', ['repeats']),
  versions: result('compare-rule', ['versions']), measured: optional(result('compare-trials')), keepVersion };
const comparedMeasurement = { measurementBase: optional(result('compare-rule', ['measurementBase'])),
  measurementFiles: recipe.measurementFiles };
const { loop: candidates, build, refine, firstReading, settle } = workflowExperimentCandidateBlocks;
const roundPosition = { kind: 'iteration', field: 'position' } as const;
const versionLimit = { kind: 'iteration', field: 'count' } as const;
const usedVersionBudget: WorkflowCondition = {
  kind: 'compare', operator: 'gte', left: evaluation(['versionsTried']), right: versionLimit,
};
const admittedRound = (path: (string | number)[]) => result('what-counts-now', path, outer(2));
const candidateMeasurements = {
  measurements: optional(result('repeat-measure')),
  refinedMeasurements: optional(result('repeat-refined')),
};
const candidateResult = {
  kind: 'json', schema: { type: 'object', required: ['idea', 'change', 'lesson'], additionalProperties: false,
    properties: { idea: { type: 'string' }, change: { type: 'string' }, lesson: { type: 'string' },
      olderLessons: { type: 'string' }, report: { type: 'object' }, pictures: {} } },
} satisfies Extract<WorkflowBlock, { kind: 'step' }>['result'];
const reportInstructions = 'Commit the candidate in your assigned worktree. Record the idea, change and lesson. If you made another finished file or page, save it as an Artifact and include report with summary and deliverables. In deliverables, give each finished Artifact as kind: artifact, artifactId, and the exact bodyVersion. Do not run the measurement or confirmation suite. When you change the product, preserve the measuring, confirming and reset commands, every file listed in measurementFiles, and what the commands measure. Do not change the benchmark scripts, fixtures, workload or reset to improve the number.';
const pictureInstructions = 'Only when the change can be seen on a screen, take a before picture of the starting revision before making the change and an after picture of your revision. Use the same view and size. If both pictures are available, put them in the assigned worktree and leave them out of the commit. Give report a summary and list the two pictures in report.deliverables, each with kind workspace_file, the current Session ID as sessionId, and its worktree-relative path. In pictures.before and pictures.after, give the same paths as path, plus width and height in pixels. The run keeps the listed picture files for you. If a picture is unavailable, carry on with the try.';
const useOnlyRankedIdea = 'When an idea is supplied, build that idea only. Leave ideas assigned to other versions to their own builders.';
const roundRule = (path: (string | number)[]) => result('what-counts-now', path, outer(1));
const { $schema: _ideasSchema, ...ideasSchema } = z.toJSONSchema(WorkflowExperimentIdeaCollectionV1Schema,
  { io: 'input', target: 'draft-7' });
const versionMeasurement = (id: string, name: string, leaf: string, producer: string) => ({
  ...repeatMeasure(id, name, admittedRound(['samples']),
    { ...measure(leaf, 'Measure the candidate', input('measurement'),
      { kind: 'from_step', producer: result(producer, [], outer(1)).producer },
      { stdin: result('what-counts-now', [], outer(3)) }), oneAtATime: true }),
  onlyWhen: exists(result(producer, ['idea'])),
});
const trialBlocks: WorkflowBlock[] = [
  {
    kind: 'step', id: rankIdeas, name: 'Rank different ideas',
    onlyWhen: equals(roundRule(['collectIdeas']), true), showProvisionalResult: true,
    onFailure: { then: 'continue' },
    document: document('Find as many genuinely different changes as you can, at least three. Each must stand alone on the assigned base. Use the goal, the admitted rule, the earlier lessons and what the person asked. Skip approaches the person marked not to try again. Give each idea a distinct name, one short reason and a group naming its kind of approach. Keep the list best first. Whenever you find a new idea, publish the entire list so far as {ideas}, including the new idea. At the end, hand in the complete list as {ideas}. Inspect the worktree without editing or measuring it.'),
    execution: { roleId: 'builder', permissionMode: 'read-only', conversation: { kind: 'fresh' },
      workspace: { ...original, baseRevision: optional(result('what-counts-now', ['baseRevision'], outer(1))) } },
    input: [result('what-counts-now', [], outer(1)), input('crossing')],
    result: { kind: 'json', schema: PluginJsonSchemaV2Schema.parse(ideasSchema) },
  },
  {
    kind: 'action', id: 'plan-versions', name: 'Read the ideas for this round', actionId,
    input: { phase: literal('plan_versions'), count: roundRule(['versionCount']),
      rankedIdeas: optional(result(rankIdeas, ['ideas'])), dontTryAgain: optional(roundRule(['dontTryAgain'])) },
  },
  {
    kind: 'loop', id: candidates, name: 'Try the ideas',
    repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'collect_outcomes', items: result('plan-versions') },
    body: [
      {
        kind: 'step', id: build, name: 'Build the candidate',
        document: document(`Build one isolated candidate. Read the starting revision in the supplied context. When the previous builder’s conversation is supplied, use its replies and lessons to continue in small steps from this worktree. ${useOnlyRankedIdea} Use the admitted rule, the retained version and the lessons. If no idea is assigned, use one of the remaining ideas unless the lessons suggest something better. When you use an assigned or remaining idea, return its name unchanged. If a confirmation status is supplied, use it when interpreting the lessons from earlier tries. Follow the person’s notes and avoid the approaches listed under tryName. For a different beginning, leave the best aside and take another approach from the original base. When at least two previous recent lessons are supplied, combine the older summary and all but the newest of those previous recent lessons into one short sentence. Return that sentence in olderLessons. ${reportInstructions} ${pictureInstructions}`),
        execution: { roleId: 'builder', workspace: { ...original, baseRevision: optional(admittedRound(['baseRevision'])) },
          conversation: { kind: 'fresh' } },
        input: [
          { ...optional(admittedRound(['worktreeIntro'])), preserveInPrompt: true },
          { kind: 'session_context', recentTurns: 1, session: optional(admittedRound(['previousBuilderSessionId'])) },
          item('idea'), admittedRound(['objective']), admittedRound(['conditions']), admittedRound(['aimFor']),
          admittedRound(['goodEnough']), admittedRound(['note']), admittedRound(['beginning']), input('crossing'),
          optional(admittedRound(['said'])), optional(admittedRound(['dontTryAgain'])),
          optional(admittedRound(['measurement'])), optional(admittedRound(['confirmation'])),
          optional(admittedRound(['confirmationReset'])), optional(admittedRound(['measurementFiles'])),
          optional(admittedRound(['previous', 'incumbent', 'readings', 0, 'source', 'revision'])),
          optional(admittedRound(['previous', 'recentLessons'])), optional(admittedRound(['previous', 'olderLessons'])),
          optional(admittedRound(['previous', 'incumbent', 'confirmationStatus'])),
          optional(admittedRound(['previous', 'remainingIdeas'])),
        ],
        onFailure: { then: 'continue' },
        result: candidateResult,
      },
      versionMeasurement('repeat-measure', 'Repeat candidate measurements', 'measure', build),
      { kind: 'action', id: firstReading, name: 'Keep the first change and its readings', actionId,
        input: { phase: literal('first_reading'), idea: item('idea'), build: optional(result(build)),
          measurements: candidateMeasurements.measurements } },
      { kind: 'action', id: 'peer-lessons', name: 'Read what the other versions learned', actionId,
        onlyWhen: { kind: 'all', conditions: [
          exists(result('plan-versions', [1], outer(1))),
          equals(result(firstReading, ['deadEnd']), false),
        ] },
        input: { phase: literal('peer_lessons') } },
      {
        kind: 'step', id: refine, name: 'Refine this version', onlyWhen: exists(result('peer-lessons', [0])),
        document: document(`Use this version’s first measurement and the available results and dead ends from the other versions. Keep this version’s distinct idea and improve it where the evidence supports a change. ${reportInstructions} ${pictureInstructions}`),
        execution: { roleId: 'builder', workspace: { kind: 'from_step', producer: result(build).producer },
          conversation: { kind: 'from_step', producer: result(build).producer } },
        input: [result('what-counts-now', [], outer(2)), result(firstReading), result('peer-lessons')],
        onFailure: { then: 'continue' },
        result: candidateResult,
      },
      versionMeasurement('repeat-refined', 'Repeat refined measurements', 'measure-refined', refine),
      { kind: 'action', id: 'plan-candidate-check', name: 'See whether the candidate still qualifies', actionId,
        onlyWhen: exists(result(build, ['idea'])),
        input: { phase: literal('plan_candidate_check'), rule: admittedRound([]),
          baseline: result('baseline-repeats', [], outer(3)), ...candidateMeasurements } },
      check(workflowExperimentCheckBlocks.candidate, result('plan-candidate-check', ['plan']),
        result('plan-candidate-check', ['plan', 'revision'])),
      { kind: 'action', id: settle, name: 'Keep the evidence from this version', actionId,
        input: { phase: literal('settle_candidate'), ...candidateMeasurements, beginning: admittedRound(['beginning']),
          build: optional(result(build)), builderSessionId: { kind: 'session', producer: result(build).producer, field: 'sessionId', optional: true },
          refinement: optional(result(refine)), plan: optional(result('plan-candidate-check', ['plan'])) } },
    ],
  },
];
const stopTrying: Extract<WorkflowCondition, { kind: 'any' }> = { kind: 'any', conditions: [
  equals(evaluation(['goodEnough']), true),
  equals(input('mode'), 'try_one_change'),
  { kind: 'all', conditions: [
    equals(result('what-counts-now', ['beginning']), 'careful'),
    { kind: 'compare', operator: 'gte', left: misses, right: input('strikes') },
  ] },
] };
const roundAnswer = result('ask-me');
const priorAnswer = optional(result('ask-me', [], previous));
const priorRule = optional(result('what-counts-now', [], previous));
const comparison = evaluation(['comparison']);
const unresolvedGuard = equals(evaluation(['guardUnresolved']), true);
const confirmationInputs = { selection: result('select-for-confirmation', ['selection']),
  measurements: optional(result('confirmation-repeats')) };

export const IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1: WorkflowDefinitionV1 = {
  version: 1,
  starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN,
  defaults: {},
  inputs: [
    { name: 'objective', valueType: 'string', required: true },
    { name: 'conditions', valueType: 'json', required: true },
    { name: 'measurement', valueType: 'string', required: false, default: '' },
    { name: 'measurementFiles', valueType: 'json', required: false, default: [],
      description: 'List the repository-relative files that define how the experiment is measured, confirmed, or reset, including scripts, imports, and fixtures.' },
    { name: 'answer', valueType: 'json', required: false },
    { name: 'winner', valueType: 'string', enum: ['person', 'results'], required: false, default: 'person' },
    { name: 'nextRound', valueType: 'string', enum: ['ask', 'continue'], required: false, default: 'ask' },
    { name: 'maxRounds', valueType: 'number', required: false, default: 1 },
    { name: 'roundDays', valueType: 'number', required: false },
    { name: 'readingAfterDays', valueType: 'number', required: false },
    { name: 'endsAtMs', valueType: 'json', required: false },
    { name: 'visitorDurationMs', valueType: 'json', required: false, default: null },
    { name: 'crossing', valueType: 'json', required: false, default: null },
    { name: 'comparison', valueType: 'json', required: false },
    { name: 'shares', valueType: 'json', required: false, default: [50, 25, 25] },
    { name: 'confirmation', valueType: 'string', required: false, default: '' },
    { name: 'confirmationReset', valueType: 'string', required: false, default: '' },
    { name: 'mode', valueType: 'string', enum: ['compare', 'try_one_change', 'keep_trying'], required: true },
    { name: 'versions', valueType: 'json', required: false, default: [] },
    { name: 'keepVersion', valueType: 'string', required: false, default: '' },
    { name: 'goodEnough', valueType: 'json', required: false, default: null },
    // Proposal context only. The baseline step measures today's version separately.
    { name: 'now', valueType: 'json', required: false },
    { name: 'aimFor', valueType: 'string', required: false, default: '' },
    { name: 'boldness', valueType: 'string', enum: ['careful', 'big_steps', 'from_scratch'], required: false, default: 'big_steps' },
    { name: 'afterRound', valueType: 'string', enum: ['continue', 'ask_me'], required: false, default: 'continue' },
    { name: 'repeats', valueType: 'number', required: false, default: 1 },
    { name: 'strikes', valueType: 'number', required: false, default: 3 },
    { name: 'maxTries', valueType: 'number', required: true },
    { name: 'maxElapsedMs', valueType: 'number', required: true },
    { name: 'note', valueType: 'string', required: false, default: '' },
    { name: WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1, valueType: 'json', required: false, default: null },
  ],
  blocks: [
    { kind: 'group', id: visitorExperiment, name: 'Run the visitor experiment', onlyWhen: workflowVisitorRequestedV1,
      body: visitorExperimentRoundsV1(), always: [finishVisitorExperimentV1()] },
    ...([
    { kind: 'action', id: 'replacement-basis', name: 'Read the prior version’s commit', actionId, onlyWhen: hasRetainedBasis,
      input: { phase: literal('replacement_basis'),
        revision: input(WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1, ['continuation', 'revision']) } },
    { kind: 'action', id: 'baseline-rule', name: 'Baseline rule', actionId, onlyWhen: prepareBaseline,
      input: { phase: literal('rule'), ...recipe, misses: literal(0) } },
    { ...repeatMeasure('retained-repeats', 'Measure the retained version', result('baseline-rule', ['samples']),
      { ...measure('retained', 'Measure the retained version', input('measurement'),
        { ...original, baseRevision: result('replacement-basis', ['revision'], outer(1)) }), onFailure: { then: 'stop' } }),
      onlyWhen: hasRetainedBasis },
    { ...repeatMeasure('baseline-repeats', 'Measure Today', result('baseline-rule', ['samples']),
      { ...measure('baseline', 'Baseline', input('measurement'), original), onFailure: { then: 'stop' } }),
      onlyWhen: prepareBaseline },
    { kind: 'action', id: 'read-baseline', name: 'Check the starting readings', actionId, onlyWhen: prepareBaseline,
      input: { phase: literal('read_baseline'), baseline: result('baseline-repeats'), conditions: recipe.conditions,
        retained: optional(result('retained-repeats')),
        priorOutcomes: input(WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1, ['outcomes']) } },
    { kind: 'action', id: 'compare-rule', name: 'Read the existing versions', actionId, onlyWhen: canCompare,
      input: { phase: literal('prepare_compare'), objective: recipe.objective, conditions: recipe.conditions,
        measurement: recipe.measurement, confirmation: recipe.confirmation, confirmationReset: recipe.confirmationReset,
        measurementFiles: recipe.measurementFiles, goodEnough: recipe.goodEnough, aimFor: recipe.aimFor, repeats: recipe.repeats, versions: input('versions'),
        baseline: optional(result('baseline-repeats')), retained: optional(result('retained-repeats')) } },
    { kind: 'loop', id: 'compare-trials', name: 'Fill missing measurements',
      onlyWhen: { kind: 'all', conditions: [canCompare, { kind: 'exists', value: result('compare-rule', ['gaps', 0]) }] },
      repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'collect_outcomes',
        items: result('compare-rule', ['gaps']) },
      body: [
        { kind: 'action', id: 'compare-index', name: 'Read the version index', actionId,
          input: { phase: literal('compare_index'), index: item('index'), revision: item('revision') } },
        repeatMeasure('compare-repeats', 'Repeat version measurements', item('samples'),
          measure('compare-measure', 'Measure existing version', input('measurement'),
            { ...original, baseRevision: result('compare-index', ['revision'], outer(1)) })),
      ],
    },
    { kind: 'action', id: 'plan-compared-checks', name: 'Find which existing versions need a check', actionId,
      onlyWhen: canCompare, input: { phase: literal('plan_compare_checks'), ...comparedInputs } },
    { ...repeat('compare-checks', 'Check the existing versions', result('plan-compared-checks', ['checks']), [
      { kind: 'action', id: 'check-compare-index', name: 'Read the checked version index', actionId,
        input: { phase: literal('compare_index'), index: item('index'), revision: item('plan', 'revision') } },
      check(workflowExperimentCheckBlocks.compared, item('plan'), result('check-compare-index', ['revision'])),
      { kind: 'action', id: 'collect-compared-check', name: 'Keep the independent answers', actionId,
        input: { phase: literal('collect_compared_check'), index: item('index') } },
    ]), onlyWhen: exists(result('plan-compared-checks', ['checks', 0])) },
    { kind: 'action', id: 'evaluate-compared', name: 'Compare the existing versions', actionId,
      onlyWhen: canCompare, input: { phase: literal('evaluate_compared'), ...comparedInputs, ...comparedMeasurement,
        checked: optional(result('compare-checks')) } },
    {
      kind: 'loop', id: 'trials', name: 'Try changes',
      repetition: {
        kind: 'until',
        maxIterations: { kind: 'input', name: 'maxTries' },
        maxElapsedMs: { kind: 'input', name: 'maxElapsedMs' },
        stopWhen: { kind: 'any', conditions: [...stopTrying.conditions,
          { kind: 'all', conditions: [exists(roundAnswer), equals(roundAnswer, 'finish')] },
          // Single-version rounds already exhaust at the engine frontier, which can read a revised bound.
          { kind: 'all', conditions: [
            usedVersionBudget,
            { kind: 'compare', operator: 'gt', left: evaluation(['versionsTried']), right: roundPosition },
          ] },
        ] },
      },
      onlyWhen: { kind: 'all', conditions: [improving, hasBaseline] },
      body: [
        {
          kind: 'action', id: 'what-counts-now', name: 'What counts now', actionId: WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1,
          input: { phase: literal('rule'), ...recipe, updates: literal({}), round: { kind: 'iteration', field: 'index' }, previous: optional(result(trialWork, ['evaluate'], previous)),
            priorRule, answer: priorAnswer, versionLimit, mode: input('mode'), starting: optional(result('read-baseline', ['starting'], outer(1))),
            baselineRevision: optional(result('read-baseline', ['baselineRevision'], outer(1))),
            misses: { ...misses, producer: result(trialWork, [], previous).producer } },
        },
        { kind: 'group', id: trialWork, name: 'Build and measure the versions', body: trialBlocks, always: [{
          kind: 'action', id: 'evaluate', name: 'Evaluate the versions', actionId,
          input: { phase: literal('evaluate'), rule: result('what-counts-now', [], outer(1)),
            round: { kind: 'iteration', field: 'index' }, baseline: result('baseline-repeats', [], outer(2)),
            retained: optional(result('retained-repeats', [], outer(2))), candidates: result(candidates),
            rankedIdeas: optional(result(rankIdeas, ['ideas'])), plannedVersions: optional(result('plan-versions')) },
        }] },
        {
          kind: 'wait', id: 'ask-me', name: 'Ask me',
          document: document('Review the result of this round. Continue within the agreed limits or finish with the best version so far.'),
          input: [comparison],
          choices: [{ id: 'continue', label: 'Continue' }, { id: 'leave_out', label: 'Leave this one out' }, { id: 'finish', label: 'Finish with the best so far' }],
          // Only while another round can follow; otherwise there is nothing to answer.
          onlyWhen: { kind: 'all', conditions: [
            not(stopTrying),
            not(usedVersionBudget),
            { kind: 'compare', operator: 'lt', left: roundPosition, right: versionLimit },
            { kind: 'any', conditions: [unresolvedGuard, { kind: 'all', conditions: [
              equals(input('afterRound'), 'ask_me'), equals(evaluation(['outcome']), 'gain'),
            ] }] },
          ] },
        },
      ],
    },
    { kind: 'action', id: 'select-for-confirmation', name: 'Read the kept version', actionId,
      onlyWhen: { kind: 'any', conditions: [canCompare, { kind: 'all', conditions: [improving, hasBaseline] }] },
      input: { phase: literal('select'), trials: optional(result('trials')),
        baseline: optional(result('baseline-repeats')),
        compared: optional(result('evaluate-compared')), compareRule: optional(result('compare-rule')) } },
    { ...repeat('confirmation-repeats', 'Repeat confirmation measurements', result('select-for-confirmation', ['selection', 'samples']), [
      { kind: 'action', id: 'confirm-reset', name: 'Reset the confirmation data', actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1,
        onlyWhen: not(noReset), execution: { workspace: confirmWorkspace },
        input: { command: resetCommand, env: { kind: 'object', fields: {
          ...sampleFields, HAPPIER_EXPERIMENT_RESET: resetCommand,
          HAPPIER_EXPERIMENT_MEASUREMENT: result('select-for-confirmation', ['selection', 'command'], outer(1)),
          HAPPIER_EXPERIMENT_SOURCE: result('select-for-confirmation', ['selection', 'measurementSource'], outer(1)),
        } } } },
      ...confirmationMeasurements,
      sample('confirm-measure', confirmationMeasurements.map(leaf => leaf.id)),
    ]),
      onlyWhen: { kind: 'exists', value: result('select-for-confirmation', ['selection']) } },
    { kind: 'action', id: 'plan-confirmation-check', name: 'See whether confirmation still qualifies', actionId,
      onlyWhen: exists(confirmationInputs.selection), input: { phase: literal('plan_confirmation_check'), ...confirmationInputs } },
    check(workflowExperimentCheckBlocks.confirmation, result('plan-confirmation-check', ['plan']),
      result('plan-confirmation-check', ['plan', 'revision'])),
    { kind: 'action', id: 'confirm', name: 'Confirm the chosen version', actionId,
      onlyWhen: exists(confirmationInputs.selection), input: { phase: literal('confirm'), ...confirmationInputs } },
    ] satisfies WorkflowBlock[]).map(block => ({
      ...block, onlyWhen: { kind: 'all' as const, conditions: [not(workflowVisitorRequestedV1), ...('onlyWhen' in block && block.onlyWhen ? [block.onlyWhen] : [])] },
    })),
    { kind: 'action', id: 'experiment-result', name: 'Retain the experiment outcome', actionId,
      input: { phase: literal('finish'), mode: input('mode'), outcome: optional(result('trials', ['outcome'])),
        baselineReason: optional(result('read-baseline', ['reason'])), visitors: optional(result(visitorExperiment, ['visitor-finish'])),
        keptVersion: optional(result('confirm', ['keptVersion'])), confirmationStatus: optional(result('confirm', ['confirmationStatus'])),
        report: optional(result('confirm', ['report'])),
        confirmationCommand: optional(result('confirm', ['command'])), confirmationReason: optional(result('confirm', ['reason'])) } },
  ],
  finalOutput: result('experiment-result'),
};

/** Freeze the person's reviewed scripts into the saved experiment, before any trigger can start it. */
export function bindReviewedExperimentCommandsV1(
  definition: WorkflowDefinitionV1, inputs: Readonly<Record<string, JsonValue>>,
): Readonly<{ definition: WorkflowDefinitionV1; inputs: Readonly<Record<string, JsonValue>> }> {
  if (definition.starterOrigin !== IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN) return { definition, inputs };
  const names = new Set(definition.inputs.filter(field => Object.hasOwn(experimentCommandStepsV1, field.name)).map(field => field.name));
  if (names.size === 0) return { definition, inputs };
  const commands = Object.fromEntries([...names].map(name => [name, inputs[name] ?? '']));
  const visitorsOnly = inputs.answer !== undefined && !commands.measurement;
  const rewrite = (block: WorkflowBlock): WorkflowBlock => {
    if (visitorsOnly && block.kind === 'action' && block.id === 'experiment-result') {
      block = { ...block, input: { phase: literal('finish'), mode: input('mode'), visitors: optional(result(visitorExperiment, ['visitor-finish'])) } };
    }
    if (block.kind === 'loop' && block.id === 'confirmation-repeats') {
      const omitted = new Set(block.body.flatMap(child => {
        if (child.kind !== 'action' || child.actionId !== MACHINES_COMMAND_RUN_ACTION_ID_V1) return [];
        const name = Object.keys(experimentCommandStepsV1).find(name => experimentCommandStepsV1[name]?.includes(child.id));
        const workspace = child.execution?.workspace;
        return (name && !commands[name]) || (workspace?.kind === 'from_step' && !commands.confirmationReset) ? [child.id] : [];
      }));
      block = { ...block, body: block.body.flatMap(child => {
        if (omitted.has(child.id)) return [];
        if (child.id !== 'confirm-measure-evidence' || child.kind !== 'action') return [child];
        return [{ ...child, input: Object.fromEntries(Object.entries(child.input).filter(([, binding]) =>
          binding.kind !== 'result' || !omitted.has(binding.producer.blockId))) }];
      }) };
    }
    return rewriteWorkflowBlockReferences(block, {
      reference: reference => reference.kind === 'input' && names.has(reference.name)
        ? literal(commands[reference.name] ?? '') : reference,
      producer: producer => producer,
      inputName: name => name,
      child: rewrite,
    });
  };
  return {
    definition: {
      ...definition,
      inputs: definition.inputs.filter(field => !names.has(field.name)),
      blocks: (visitorsOnly ? definition.blocks.filter(block => block.id === visitorExperiment || block.id === 'experiment-result') : definition.blocks)
        .map(rewrite),
      ...(definition.onRunFailure ? { onRunFailure: definition.onRunFailure.map(rewrite) } : {}),
      ...(definition.alwaysAtEnd ? { alwaysAtEnd: definition.alwaysAtEnd.map(rewrite) } : {}),
    },
    inputs: Object.fromEntries(Object.entries(inputs).filter(([name]) => !names.has(name))),
  };
}
