import { z } from '../../zodRuntimePolicy.js';
import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { PluginJsonSchemaV2Schema } from '../../plugins/contributions/jsonSchema.js';
import { projectWorkflowGoalCriterionV1, WorkflowGoalCheckConditionAnswerV1Schema, WorkflowGoalConditionIdV1Schema,
  WorkflowGoalCriterionV1Schema, type WorkflowGoalConditionV1, type WorkflowGoalMeasurementSourceV1 } from '../workflowGoalConditionsV1.js';
import { WorkflowBlockIdProtocolSchema } from '../workflowBlockIdProtocol.js';
import { WorkflowMetricPeriodV1Schema } from '../workflowMetricSeriesV1.js';
import { prepareWorkflowReadingInvocationV1, WorkflowReadingMetadataV1Schema } from '../workflowReadingV1.js';
import type { WorkflowActionLeafV1, WorkflowDefinitionV1, WorkflowStep } from '../workflowV1.js';
import { ACTION_INVOKE_ACTION_ID_V1, MACHINES_COMMAND_RUN_ACTION_ID_V1, SESSION_GOAL_ACTION_IDS_V1 } from '../../actions/actionIds.js';
import { PROJECT_SCRIPT_RUN_ACTION_ID_V1 } from '../../actions/projectActionIdsV1.js';
import { WORKFLOW_TRIGGER_REMOVE_ACTION_ID } from '../../actions/workflowTriggerActionIds.js';
import type { JsonValue } from '../../json/strictJsonValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SECOND_OPINION_RESULT_SCHEMA_V1 } from '../../prompts/roles/builtInRolesV1.js';
import { agent, input, literal, result } from './definitionParts.js';

const { $schema: _schema, ...conditionAnswerSchema } = z.toJSONSchema(WorkflowGoalCheckConditionAnswerV1Schema,
  { target: 'draft-07', io: 'input' });

const conditionAnswers = { type: 'array', items: PluginJsonSchemaV2Schema.parse(conditionAnswerSchema) } as const;

const KEEP_GOING_ROUND_BLOCK_ID = 'turns';
export const KEEP_GOING_GOAL_SOURCES_BLOCK_ID = 'goal-sources';
export const KEEP_GOING_CHECK_STEP_ID = 'check';
export const KEEP_GOING_OPINION_STEP_ID = 'second-opinion';
// The host supplies this field after checking where the evidence was published.
export const KEEP_GOING_SCOPE_CHANGED_FIELD = 'goalScopeChanged';
export const KEEP_GOING_SCOPE_CHANGED_ARM = 3;
export const KEEP_GOING_OPINION_PENDING = 'independent_opinion_pending';
export const KEEP_GOING_CHECK_PROMPT =
  'Check the supplied goal and most recent turn. Return progress, no_progress, or done with an evidence-based reason. Mark done only when the goal is met. '
  + 'If the goal has conditions, answer each one in conditionAnswers using its id, a verdict of met, not_met, or not_known, and a short reason. '
  + 'Use not_known for a condition you cannot establish from the evidence you have.';
export const KEEP_GOING_OPINION_PROMPT =
  'Before this goal is marked complete, check whether it is really met, including each condition that requires independent proof. Agree only if you can establish all of them.';

const checkCases = ' For a condition with fixed cases, include conditionId and caseId in each case answer.';
const KEEP_GOING_CASE_CHECK_PROMPT = KEEP_GOING_CHECK_PROMPT + checkCases;
const KEEP_GOING_CASE_OPINION_PROMPT = KEEP_GOING_OPINION_PROMPT
  + ' In conditionAnswers, report each independently checked fixed case with its conditionId, caseId, verdict (met, not_met, or not_known), and a short reason.';

const keepGoingOpinionResult = {
  kind: 'json',
  schema: PluginJsonSchemaV2Schema.parse({
    ...SECOND_OPINION_RESULT_SCHEMA_V1,
    properties: { ...SECOND_OPINION_RESULT_SCHEMA_V1.properties, conditionAnswers },
  }),
} satisfies WorkflowStep['result'];

export function isKeepGoingCheckStepV1(step: Pick<WorkflowStep, 'id' | 'document'>): boolean {
  return step.id === KEEP_GOING_CHECK_STEP_ID
    && (step.document.text === KEEP_GOING_CASE_CHECK_PROMPT || step.document.text === KEEP_GOING_CHECK_PROMPT);
}

export function isKeepGoingOpinionStepV1(step: Pick<WorkflowStep, 'id' | 'document'>): boolean {
  return step.id === KEEP_GOING_OPINION_STEP_ID
    && (step.document.text === KEEP_GOING_CASE_OPINION_PROMPT || step.document.text === KEEP_GOING_OPINION_PROMPT);
}

/** Metadata retained by the check, with no executable input from the evidence-producing Actions. */
export const KeepGoingGoalSourceSnapshotV1Schema = lazyZodSchema(() => z.strictObject({
  goalId: z.string().check(z.minLength(1)),
  revision: z.string().check(z.minLength(1)),
  conditions: z.array(WorkflowGoalCriterionV1Schema),
  sources: z.array(z.strictObject({
    conditionId: WorkflowGoalConditionIdV1Schema,
    blockId: asProtocolZod(WorkflowBlockIdProtocolSchema),
    reading: z.optional(z.extend(z.omit(WorkflowReadingMetadataV1Schema, { period: true }), {
      range: z.optional(WorkflowMetricPeriodV1Schema), action: asProtocolZod(PluginContributionIdentityV1Schema),
    })),
  })),
}));
export type KeepGoingGoalSourceSnapshotV1 = z.infer<typeof KeepGoingGoalSourceSnapshotV1Schema>;

export function readKeepGoingGoalSourcesV1(conditions: readonly WorkflowGoalConditionV1[] | undefined): readonly Readonly<{
  conditionId: string;
  blockId: string;
  name: string;
  source: WorkflowGoalMeasurementSourceV1;
}>[] {
  return conditions?.flatMap((condition, index) => condition.kind === 'measure' && condition.source ? [{
    conditionId: condition.id, blockId: `goal-source-${index + 1}`, name: condition.name, source: condition.source,
  }] : []) ?? [];
}

/** Materialize the admitted Goal's sources as part of the authored round before the ordinary Workflow admission. */
export function bindKeepGoingGoalSourcesV1(
  definition: WorkflowDefinitionV1,
  goal: Readonly<{ id: string; revision: string; conditions?: readonly WorkflowGoalConditionV1[] }>,
): WorkflowDefinitionV1 {
  if (!goal.conditions) return definition;
  const sources = readKeepGoingGoalSourcesV1(goal.conditions);
  if (sources.length === 0) return definition;
  const leaves = sources.map(({ blockId, name, source }): WorkflowActionLeafV1 => {
    const common = { kind: 'action', id: blockId, name: `Measure ${name}`, onFailure: { then: 'continue' } } as const;
    if (source.kind === 'reading') {
      const { binding, range } = source;
      const readingInput: WorkflowActionLeafV1['input'][string] = range
        ? literal(prepareWorkflowReadingInvocationV1(binding, range).input)
        : { kind: 'object', fields: {
            ...Object.fromEntries(Object.entries(binding.inputs).map(([field, value]) => [field, literal(value)])),
            [binding.rangeInput]: { kind: 'metric_series_range', granularity: binding.granularity },
          } };
      return { ...common, actionId: ACTION_INVOKE_ACTION_ID_V1, report: { kind: 'reading' },
        input: { action: literal(binding.action), input: readingInput, requiredReadOnly: literal(true) } };
    }
    const input: Readonly<Record<string, JsonValue | undefined>> = source.input;
    return {
      ...common,
      actionId: source.kind === 'command' ? MACHINES_COMMAND_RUN_ACTION_ID_V1 : PROJECT_SCRIPT_RUN_ACTION_ID_V1,
      input: Object.fromEntries(Object.entries(input).flatMap(([field, value]) => value === undefined ? [] : [[field, literal(value)]])),
      report: source.report,
    };
  });
  const sourceBranch = {
    kind: 'if', id: KEEP_GOING_GOAL_SOURCES_BLOCK_ID, name: 'Measure current Goal',
    when: { kind: 'compare', operator: 'eq', left: { kind: 'session_context_field', field: 'goal.currentRevision' },
      right: literal(goal.revision) },
    then: leaves, otherwise: [],
  } satisfies WorkflowDefinitionV1['blocks'][number];
  const checkedGoal = literal({
    goalId: goal.id, revision: goal.revision, conditions: goal.conditions.map(projectWorkflowGoalCriterionV1),
    sources: sources.map(({ conditionId, blockId, source }) => ({ conditionId, blockId,
      ...(source.kind === 'reading' ? { reading: {
        ...(source.range === undefined ? {} : { range: source.range }), action: source.binding.action,
        measure: source.binding.measure, subject: source.binding.subject, unit: source.binding.unit,
      } } : {}),
    })),
  } satisfies KeepGoingGoalSourceSnapshotV1);
  return { ...definition, blocks: definition.blocks.map(block =>
    block.kind === 'loop' && block.id === KEEP_GOING_ROUND_BLOCK_ID
      ? { ...block, body: block.body.flatMap(leaf => leaf.kind === 'step' && leaf.id === KEEP_GOING_CHECK_STEP_ID
        ? [sourceBranch, { ...leaf, input: [...leaf.input, checkedGoal] }]
        : [leaf]) }
      : block) };
}

const checkVerdict = result(KEEP_GOING_CHECK_STEP_ID, ['verdict']);
const pendingOpinion = (scope: Parameters<typeof result>[2]) => ({
  kind: 'compare' as const, operator: 'eq' as const,
  left: result(KEEP_GOING_CHECK_STEP_ID, ['verdict'], scope), right: literal(KEEP_GOING_OPINION_PENDING),
});

const opinionScopeCurrent = { kind: 'not', condition: { kind: 'exists',
  value: result(KEEP_GOING_OPINION_STEP_ID, [KEEP_GOING_SCOPE_CHANGED_FIELD], { kind: 'outer', levels: 1 }),
} } as const;

export const KEEP_GOING_WORKFLOW_V1: WorkflowDefinitionV1 = {
  version: 1, defaults: {},
  inputs: [
    { name: 'maxRounds', valueType: 'number', required: false, default: 4 },
    { name: 'strikes', valueType: 'number', required: false, default: 3 },
    { name: 'secondOpinion', valueType: 'boolean', required: false, default: false },
    { name: 'automationId', valueType: 'string', required: false },
    { name: 'triggerId', valueType: 'string', required: false },
    { name: 'firingTrigger', valueType: 'json', required: false },
  ],
  blocks: [
    {
      kind: 'loop', id: KEEP_GOING_ROUND_BLOCK_ID, name: 'Keep going until done',
      repetition: { kind: 'until', maxIterations: { kind: 'input', name: 'maxRounds' },
        stopWhen: { kind: 'any', conditions: [
          { kind: 'any', conditions: [
            { kind: 'compare', operator: 'eq', left: checkVerdict, right: literal('done') },
            { kind: 'all', conditions: [
              pendingOpinion({ kind: 'current' }),
              { kind: 'exists', value: result('goal-met', ['second-opinion-disagreed', 'complete-goal']) },
            ] },
          ] },
          { kind: 'all', conditions: [
            { kind: 'exists', value: { kind: 'session_context_field', field: 'goal.tokenBudget' } },
            { kind: 'exists', value: { kind: 'session_context_field', field: 'usage.tokensUsed' } },
            { kind: 'compare', operator: 'gte', left: { kind: 'session_context_field', field: 'usage.tokensUsed' },
              right: { kind: 'session_context_field', field: 'goal.tokenBudget' } },
          ] },
          { kind: 'compare', operator: 'gte', left: { kind: 'loop_trailing_count', producer: result('check').producer,
            path: ['verdict'], equals: 'no_progress' }, right: input('strikes') },
          { kind: 'any', conditions: [
            { kind: 'exists', value: result(KEEP_GOING_CHECK_STEP_ID, [KEEP_GOING_SCOPE_CHANGED_FIELD]) },
            { kind: 'exists', value: result('goal-met', [KEEP_GOING_OPINION_STEP_ID, KEEP_GOING_SCOPE_CHANGED_FIELD]) },
          ] },
        ] } },
      body: [
        { kind: 'step', id: 'continue', name: 'Keep going toward your goal', document: { text: 'Keep going toward your goal.', references: [], attachments: [] },
          execution: { conversation: { kind: 'origin_session' } },
          onlyWhen: { kind: 'compare', operator: 'gt', left: { kind: 'iteration', field: 'index' }, right: literal(0) },
          input: [{ kind: 'session_context', recentTurns: 0 }], result: { kind: 'text' } },
        {
          ...agent(KEEP_GOING_CHECK_STEP_ID, 'Check progress', 'judge',
            KEEP_GOING_CASE_CHECK_PROMPT,
            [{ kind: 'session_context', recentTurns: 1 }], true),
          execution: { roleId: 'judge', executionTarget: { kind: 'detached_run' },
            conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
          result: { kind: 'json', schema: { type: 'object', required: ['verdict'], additionalProperties: false,
            properties: {
              verdict: { type: 'string', enum: ['progress', 'no_progress', 'done'] }, reason: { type: 'string' },
              conditionAnswers,
            } } },
        },
        {
          kind: 'if', id: 'goal-met', name: 'If the goal is met', when: { kind: 'any', conditions: [
            { kind: 'compare', operator: 'eq', left: checkVerdict, right: literal('done') },
            pendingOpinion({ kind: 'current' }),
          ] },
          then: [
            {
              ...agent(KEEP_GOING_OPINION_STEP_ID, 'Ask for a second opinion', 'second_opinion',
                KEEP_GOING_CASE_OPINION_PROMPT,
                [{ kind: 'session_context', recentTurns: 1 }], true),
              onlyWhen: { kind: 'any', conditions: [
                { kind: 'compare', operator: 'eq', left: input('secondOpinion'), right: literal(true) },
                pendingOpinion({ kind: 'outer', levels: 1 }),
              ] },
              execution: { roleId: 'second_opinion', executionTarget: { kind: 'detached_run' },
                conversation: { kind: 'fresh' }, permissionMode: 'read-only' }, result: keepGoingOpinionResult,
            },
            {
              kind: 'if', id: 'second-opinion-disagreed', name: 'If the second opinion disagrees', when: { kind: 'all', conditions: [
                { kind: 'exists', value: result('second-opinion') },
                { kind: 'compare', operator: 'neq', left: result('second-opinion', ['verdict']), right: literal('agree') },
              ] },
              then: [{ kind: 'action', id: 'notify', name: 'Tell me about it', actionId: 'notifications.notify_me',
                onlyWhen: opinionScopeCurrent, input: {
                  title: literal('Second opinion disagreed'), message: literal('The goal is still open. Open the run to see why.'),
                } }],
              otherwise: [
                { kind: 'action', id: 'complete-goal', name: 'Mark the goal complete', actionId: SESSION_GOAL_ACTION_IDS_V1.set,
                  onFailure: { then: 'continue' }, onlyWhen: opinionScopeCurrent,
                  input: {
                    sessionId: { kind: 'origin_session_id' }, status: literal('complete'),
                    expectedRevision: { kind: 'session_context_field', field: 'goal.revision',
                      producer: { blockId: 'check', scope: { kind: 'outer', levels: 2 } } },
                    expectedContinuation: input('firingTrigger'),
                  } },
                { kind: 'action', id: 'detach', name: 'Stop keeping going', actionId: WORKFLOW_TRIGGER_REMOVE_ACTION_ID,
                  onFailure: { then: 'continue' },
                  onlyWhen: { kind: 'all', conditions: [
                    { kind: 'exists', value: input('automationId') }, { kind: 'exists', value: input('triggerId') },
                    { kind: 'exists', value: result('complete-goal') },
                  ] }, input: { automationId: input('automationId'), triggerId: input('triggerId'),
                    expectedRevision: input('firingTrigger', ['expectedRevision']),
                  } },
              ],
            },
          ], otherwise: [],
        },
      ],
    },
  ],
  finalOutput: result(KEEP_GOING_ROUND_BLOCK_ID, ['outcome']),
};
