import { EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID } from '../../inputs/inputTypes.js';
import type { PortableComposerAttachmentV1Schema } from '../../runtime/input/composerAttachmentV1.js';
import type { z } from '../../zodRuntimePolicy.js';
import type { WorkflowDefinitionV1 } from '../workflowV1.js';
import { agent, document, input, result } from './definitionParts.js';

export const PLAN_WITH_A_PANEL_BUILTIN_ID = 'builtin:plan-with-a-panel' as const;
const participantPlannersId = 'participant-planners';
const synthesisId = 'synthesis';

const plannerPrompt = 'Draft a read-only plan for the supplied request. Explain the reasoning, evidence, risks and disagreements. Do not implement changes.';

export const PLAN_WITH_A_PANEL_WORKFLOW_V1: WorkflowDefinitionV1 = {
  version: 1, defaults: {},
  inputs: [
    { name: 'request', presentation: { title: { key: 'workflows.builtins.planWithAPanel.inputs.request', fallback: 'Request' },
      placeholder: { key: 'workflows.builtins.planWithAPanel.inputs.requestPlaceholder', fallback: 'What should the panel plan?' } }, valueType: 'string', required: true },
    { name: 'engines', presentation: { title: { key: 'workflows.builtins.planWithAPanel.inputs.engines', fallback: 'Planners' } }, valueType: 'json', required: false, optionsSourceId: EXECUTION_BACKENDS_ENABLED_OPTIONS_SOURCE_ID },
    { name: 'participants', presentation: { title: { key: 'workflows.builtins.patternInputs.participants', fallback: 'Participants' } }, valueType: 'json', required: false, multiple: true, inputType: { hostType: 'agentParticipant' }, conflictsWith: ['engines'] },
    { name: 'previousRoundContext', presentation: { title: { key: 'workflows.builtins.patternInputs.previousRoundContext', fallback: 'Previous round' } }, valueType: 'json', required: false, default: null },
  ],
  blocks: [
    {
      kind: 'loop', id: 'planners', name: 'Plan with a panel', onlyWhen: { kind: 'exists', value: input('engines') },
      repetition: { kind: 'items', items: input('engines'), execution: 'parallel', failurePolicy: 'collect_outcomes' },
      body: [{ kind: 'step', id: 'plan', name: 'Draft a plan', document: document(plannerPrompt),
        execution: { engine: { kind: 'item', field: 'value' }, executionTarget: { kind: 'detached_run' }, conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
        input: [input('request'), input('previousRoundContext')], result: { kind: 'text' } }],
    },
    { kind: 'loop', id: participantPlannersId, name: 'Plan with the selected participants', onlyWhen: { kind: 'exists', value: input('participants') },
      repetition: { kind: 'items', items: input('participants'), execution: 'parallel', failurePolicy: 'collect_outcomes' },
      body: [{ kind: 'step', id: 'participant-plan', name: 'Draft a plan', document: document(plannerPrompt),
        execution: { participant: { kind: 'item', field: 'value' }, permissionMode: 'read-only' },
        input: [input('request'), input('previousRoundContext')], result: { kind: 'text' } }] },
    {
      ...agent(synthesisId, 'Synthesize the plan', 'planner',
        'Produce the requested plan. Treat planner results as evidence, preserve failed or missing coverage, and resolve disagreements or list them as open questions. Return a document explaining why, risks and open questions, plus a proposed workflow only if valid.',
        [input('request'), input('previousRoundContext'), { ...result('planners'), optional: true }, { ...result(participantPlannersId), optional: true }], true),
      execution: { roleId: 'planner', executionTarget: { kind: 'detached_run' }, permissionMode: 'read-only' },
      pauseForReview: true,
      result: { kind: 'json', schema: {
        type: 'object', required: ['document'], additionalProperties: false,
        properties: { document: { type: 'string' }, proposal: { type: 'object' } },
      } },
    },
  ],
  finalOutput: result(synthesisId),
};

/** A Session start's reference belongs on the admitted reviewer inputs, not in the request text. */
export function bindPlanWithAPanelSubjectV1(
  subject: z.infer<typeof PortableComposerAttachmentV1Schema>,
): WorkflowDefinitionV1 {
  return bindPlanWithAPanelSubjectsV1([subject]);
}

export function bindPlanWithAPanelSubjectsV1(
  subjects: readonly z.infer<typeof PortableComposerAttachmentV1Schema>[],
): WorkflowDefinitionV1 {
  const attach = (block: WorkflowDefinitionV1['blocks'][number]) => block.kind === 'step'
    ? { ...block, document: { ...block.document, attachments: [...block.document.attachments, ...subjects] } }
    : block;

  const definition = PLAN_WITH_A_PANEL_WORKFLOW_V1;
  return { ...definition, blocks: definition.blocks.map(block => {
    if (block.kind === 'loop' && block.id === participantPlannersId) {
      return { ...block, body: block.body.map(step => step.kind === 'step'
        ? attach({ ...step, execution: { ...step.execution, executionTarget: { kind: 'detached_run' } } })
        : step) };
    }
    if (block.kind === 'loop' && block.id === 'planners') {
      return { ...block, body: block.body.map(attach) };
    }
    return block.id === synthesisId ? attach(block) : block;
  }) };
}
