import { z } from '../../zodRuntimePolicy.js';
import { PluginJsonSchemaV2Schema } from '../../plugins/contributions/jsonSchema.js';
import { WorkflowGoalCheckConditionAnswerV1Schema } from '../workflowGoalConditionsV1.js';
import type { WorkflowDefinitionV1 } from '../workflowV1.js';
import { SESSION_GOAL_ACTION_IDS_V1 } from '../../actions/actionIds.js';
import { WORKFLOW_TRIGGER_REMOVE_ACTION_ID } from '../../actions/workflowTriggerActionIds.js';
import { agent, input, literal, result, SECOND_OPINION_RESULT_V1 } from './definitionParts.js';

const { $schema: _schema, ...conditionAnswerSchema } = z.toJSONSchema(WorkflowGoalCheckConditionAnswerV1Schema,
  { target: 'draft-07', io: 'input' });

export const KEEP_GOING_CHECK_STEP_ID = 'check';
export const KEEP_GOING_OPINION_STEP_ID = 'second-opinion';
export const KEEP_GOING_OPINION_PENDING = 'independent_opinion_pending';
export const KEEP_GOING_CHECK_PROMPT =
  'Check the supplied goal and most recent turn. Return progress, no_progress, or done with an evidence-based reason. Mark done only when the goal is met. '
  + 'If the goal has conditions, answer each one in conditionAnswers using its id, a verdict of met, not_met, or not_known, and a short reason. '
  + 'Use not_known for a condition you cannot establish from the evidence you have.';
export const KEEP_GOING_OPINION_PROMPT =
  'Before this goal is marked complete, check whether it is really met, including each condition that requires independent proof. Agree only if you can establish all of them.';

const checkVerdict = result(KEEP_GOING_CHECK_STEP_ID, ['verdict']);
const pendingOpinion = (scope: Parameters<typeof result>[2]) => ({
  kind: 'compare' as const, operator: 'eq' as const,
  left: result(KEEP_GOING_CHECK_STEP_ID, ['verdict'], scope), right: literal(KEEP_GOING_OPINION_PENDING),
});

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
      kind: 'loop', id: 'turns', name: 'Keep going until done',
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
        ] } },
      body: [
        { kind: 'step', id: 'continue', name: 'Keep going toward your goal', document: { text: 'Keep going toward your goal.', references: [], attachments: [] },
          execution: { conversation: { kind: 'origin_session' } },
          onlyWhen: { kind: 'compare', operator: 'gt', left: { kind: 'iteration', field: 'index' }, right: literal(0) },
          input: [{ kind: 'session_context', recentTurns: 0 }], result: { kind: 'text' } },
        {
          ...agent(KEEP_GOING_CHECK_STEP_ID, 'Check progress', 'judge',
            KEEP_GOING_CHECK_PROMPT,
            [{ kind: 'session_context', recentTurns: 1 }], true),
          execution: { roleId: 'judge', executionTarget: { kind: 'detached_run' },
            conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
          result: { kind: 'json', schema: { type: 'object', required: ['verdict'], additionalProperties: false,
            properties: {
              verdict: { type: 'string', enum: ['progress', 'no_progress', 'done'] }, reason: { type: 'string' },
              conditionAnswers: { type: 'array', items: PluginJsonSchemaV2Schema.parse(conditionAnswerSchema) },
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
                KEEP_GOING_OPINION_PROMPT,
                [{ kind: 'session_context', recentTurns: 1 }], true),
              onlyWhen: { kind: 'any', conditions: [
                { kind: 'compare', operator: 'eq', left: input('secondOpinion'), right: literal(true) },
                pendingOpinion({ kind: 'outer', levels: 1 }),
              ] },
              execution: { roleId: 'second_opinion', executionTarget: { kind: 'detached_run' },
                conversation: { kind: 'fresh' }, permissionMode: 'read-only' }, result: SECOND_OPINION_RESULT_V1,
            },
            {
              kind: 'if', id: 'second-opinion-disagreed', name: 'If the second opinion disagrees', when: { kind: 'all', conditions: [
                { kind: 'exists', value: result('second-opinion') },
                { kind: 'compare', operator: 'neq', left: result('second-opinion', ['verdict']), right: literal('agree') },
              ] },
              then: [{ kind: 'action', id: 'notify', name: 'Tell me about it', actionId: 'notifications.notify_me', input: {
                title: literal('Second opinion disagreed'), message: literal('The goal is still open. Open the run to see why.'),
              } }],
              otherwise: [
                { kind: 'action', id: 'complete-goal', name: 'Mark the goal complete', actionId: SESSION_GOAL_ACTION_IDS_V1.set,
                  onFailure: { then: 'continue' },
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
  finalOutput: result('turns', ['outcome']),
};
