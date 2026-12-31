import { MACHINES_COMMAND_RUN_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from '../workflowEffectActionIdsV1.js';
import { WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from '../workflowStartPreparationV1.js';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '../workflowStarterOriginV1.js';
import { WORKFLOW_EXPERIMENT_CHECK_INSTRUCTIONS, workflowExperimentCheckBlocks } from '../workflowExperimentV1.js';
import type { WorkflowDefinitionV1, WorkflowActionLeafV1, WorkflowBlock } from '../workflowV1.js';
import type { WorkflowCondition, WorkflowValueReference } from '../workflowReferenceV1.js';
import { WORKFLOW_READING_RESULT_FIELD_V1 } from '../workflowReportDeclarationV1.js';
import { document, input, literal, result } from './definitionParts.js';

import { visitorExperimentRoundsV1, workflowVisitorRequestedV1 } from './visitorExperimentRound.js';

export const IMPROVE_THROUGH_EXPERIMENTS_BUILTIN_ID = IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN;

const previous = { kind: 'previous_iteration', loopBlockId: 'trials' } as const;
const optional = (value: ReturnType<typeof result>) => ({ ...value, optional: true as const });
const equals = (left: WorkflowValueReference, right: string | boolean): WorkflowCondition =>
  ({ kind: 'compare', operator: 'eq', left, right: literal(right) });
const misses: Extract<WorkflowValueReference, { kind: 'loop_trailing_count' }> = {
  kind: 'loop_trailing_count',
  producer: result('evaluate').producer,
  path: ['strike'],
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
const candidateInputs = { rule: result('what-counts-now'), round: { kind: 'iteration', field: 'index' } as const,
  baseline: result('baseline-repeats', [], outer(1)), retained: optional(result('retained-repeats', [], outer(1))),
  measurements: optional(result('repeat-measure')),
  build: optional(result('build')) };
const admittedRound = (path: (string | number)[]) => result('what-counts-now', path);
const stopTrying: Extract<WorkflowCondition, { kind: 'any' }> = { kind: 'any', conditions: [
  equals(result('evaluate', ['goodEnough']), true),
  equals(input('mode'), 'try_one_change'),
  { kind: 'all', conditions: [
    equals(admittedRound(['beginning']), 'careful'),
    { kind: 'compare', operator: 'gte', left: misses, right: input('strikes') },
  ] },
] };
const roundAnswer = result('ask-me');
const priorAnswer = optional(result('ask-me', [], previous));
const priorRule = optional(result('what-counts-now', [], previous));
const comparison = result('evaluate', ['comparison']);
const comparisonReason = result('evaluate', ['comparison', 'candidates', 0, 'reason']);
const unresolvedGuard: WorkflowCondition = { kind: 'all', conditions: [
  exists(comparisonReason), equals(comparisonReason, 'guard_unresolved'),
] };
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
    { name: 'endsAtMs', valueType: 'number', required: false },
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
    ...visitorExperimentRoundsV1(),
    ...([
    { kind: 'action', id: 'replacement-basis', name: 'Read the prior version’s commit', actionId, onlyWhen: hasRetainedBasis,
      input: { phase: literal('replacement_basis'),
        revision: input(WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1, ['continuation', 'revision']) } },
    { kind: 'action', id: 'baseline-rule', name: 'Baseline rule', actionId, onlyWhen: prepareBaseline,
      input: { phase: literal('rule'), ...recipe, misses: literal(0) } },
    { ...repeatMeasure('baseline-repeats', 'Measure Today', result('baseline-rule', ['samples']),
      { ...measure('baseline', 'Baseline', input('measurement'), original), onFailure: { then: 'stop' } }),
      onlyWhen: prepareBaseline },
    { ...repeatMeasure('retained-repeats', 'Measure the retained version', result('baseline-rule', ['samples']),
      { ...measure('retained', 'Measure the retained version', input('measurement'),
        { ...original, baseRevision: result('replacement-basis', ['revision'], outer(1)) }), onFailure: { then: 'stop' } }),
      onlyWhen: hasRetainedBasis },
    { kind: 'action', id: 'read-baseline', name: 'Check the starting readings', actionId, onlyWhen: prepareBaseline,
      input: { phase: literal('read_baseline'), baseline: result('baseline-repeats'), conditions: recipe.conditions,
        retained: optional(result('retained-repeats')),
        priorOutcomes: input(WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1, ['outcomes']) } },
    { kind: 'action', id: 'compare-rule', name: 'Read the existing versions', actionId, onlyWhen: canCompare,
      input: { phase: literal('prepare_compare'), objective: recipe.objective, conditions: recipe.conditions,
        measurement: recipe.measurement, confirmation: recipe.confirmation, confirmationReset: recipe.confirmationReset,
        goodEnough: recipe.goodEnough, aimFor: recipe.aimFor, repeats: recipe.repeats, versions: input('versions'),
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
      kind: 'loop', id: 'trials', name: 'Try changes', runWhen: 'always',
      repetition: {
        kind: 'until',
        maxIterations: { kind: 'input', name: 'maxTries' },
        maxElapsedMs: { kind: 'input', name: 'maxElapsedMs' },
        stopWhen: { kind: 'any', conditions: [...stopTrying.conditions,
          { kind: 'all', conditions: [exists(roundAnswer), equals(roundAnswer, 'finish')] },
        ] },
      },
      onlyWhen: { kind: 'all', conditions: [improving, hasBaseline] },
      body: [
        {
          kind: 'action', id: 'what-counts-now', name: 'What counts now', actionId: WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1,
          input: { phase: literal('rule'), ...recipe, updates: literal({}), round: { kind: 'iteration', field: 'index' }, previous: optional(result('evaluate', [], previous)),
            priorRule, answer: priorAnswer, starting: optional(result('read-baseline', ['starting'], outer(1))),
            misses: { ...misses, producer: result('evaluate', [], previous).producer } },
        },
        {
          kind: 'step', id: 'build', name: 'Build the candidate',
          document: document('Build one isolated candidate. Use the admitted rule, the retained best and the lessons. Follow the person’s notes and avoid the approaches listed under tryName. For a different beginning, leave the best aside and take another approach from the original base. Commit the candidate in your assigned worktree. Record the idea, change and lesson. If you made a finished file or page, save it as an Artifact and include report with summary and deliverables. In deliverables, give each finished Artifact as kind: artifact, artifactId, and the exact bodyVersion. Do not run the measurement or confirmation suite. When you change the product, preserve the measuring, confirming and reset commands and every file listed in measurementFiles.'),
          execution: { roleId: 'builder', workspace: { ...original, baseRevision: optional(result('what-counts-now', ['baseRevision'])) },
            conversation: { kind: 'fresh' } },
          input: [
            admittedRound(['objective']), admittedRound(['conditions']), admittedRound(['aimFor']),
            admittedRound(['goodEnough']), admittedRound(['note']), admittedRound(['beginning']),
            optional(admittedRound(['said'])), optional(admittedRound(['dontTryAgain'])),
            optional(admittedRound(['measurement'])), optional(admittedRound(['confirmation'])),
            optional(admittedRound(['confirmationReset'])), optional(admittedRound(['measurementFiles'])),
            optional(admittedRound(['previous', 'incumbent', 'readings', 0, 'source', 'revision'])),
            optional(admittedRound(['previous', 'recentLessons'])), optional(admittedRound(['previous', 'olderLessons'])),
          ],
          onFailure: { then: 'continue' },
          result: { kind: 'json', schema: { type: 'object', required: ['idea', 'change', 'lesson'], additionalProperties: false,
            properties: { idea: { type: 'string' }, change: { type: 'string' }, lesson: { type: 'string' }, report: { type: 'object' } } } },
        },
        { ...repeatMeasure('repeat-measure', 'Repeat candidate measurements', result('what-counts-now', ['samples']),
          measure('measure', 'Measure the candidate', input('measurement'),
            { kind: 'from_step', producer: result('build', [], outer(1)).producer },
            { stdin: result('what-counts-now', [], outer(1)) })),
          onlyWhen: { kind: 'exists', value: result('build', ['idea']) } },
        { kind: 'action', id: 'plan-candidate-check', name: 'See whether the candidate still qualifies', actionId,
          input: { phase: literal('plan_candidate_check'), ...candidateInputs } },
        check(workflowExperimentCheckBlocks.candidate, result('plan-candidate-check', ['plan']),
          result('plan-candidate-check', ['plan', 'revision'])),
        {
          kind: 'action', id: 'evaluate', name: 'Evaluate the candidate', runWhen: 'always', actionId,
          input: { phase: literal('evaluate'), ...candidateInputs },
        },
        {
          kind: 'wait', id: 'ask-me', name: 'Ask me',
          document: document('Review the result of this round. Continue within the agreed limits or finish with the best version so far.'),
          input: [comparison],
          choices: [{ id: 'continue', label: 'Continue' }, { id: 'leave_out', label: 'Leave this one out' }, { id: 'finish', label: 'Finish with the best so far' }],
          // Only while another round can follow; otherwise there is nothing to answer.
          onlyWhen: { kind: 'all', conditions: [
            not(stopTrying),
            { kind: 'compare', operator: 'lt', left: { kind: 'iteration', field: 'position' }, right: input('maxTries') },
            { kind: 'any', conditions: [unresolvedGuard, { kind: 'all', conditions: [
              equals(input('afterRound'), 'ask_me'), equals(result('evaluate', ['outcome']), 'gain'),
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
    { kind: 'action', id: 'experiment-result', name: 'Retain the experiment outcome', actionId, runWhen: 'always',
      input: { phase: literal('finish'), mode: input('mode'), outcome: optional(result('trials', ['outcome'])),
        baselineReason: optional(result('read-baseline', ['reason'])), visitors: optional(result('visitor-finish')),
        keptVersion: optional(result('confirm', ['keptVersion'])), report: optional(result('confirm', ['report'])),
        confirmationCommand: optional(result('confirm', ['command'])), confirmationReason: optional(result('confirm', ['reason'])) } },
  ],
  finalOutput: result('experiment-result'),
};
