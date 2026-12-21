import { describe, expect, it } from 'vitest';
import { validateWorkflowDefinition } from './workflowValidationV1.js';
import type { WorkflowDefinitionV1, WorkflowStep } from './workflowV1.js';

const step = (id: string): WorkflowStep => ({ kind: 'step', id,
  document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' } });
const result = (id: string) => ({ kind: 'result' as const,
  producer: { blockId: id, scope: { kind: 'current' as const } }, path: [] });

describe('Workflow handler exists validation', () => {
  it('accepts exists guards for an unrun producer without hiding unrelated handler warnings', () => {
    const workflow: WorkflowDefinitionV1 = { version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [step('first'), step('other')], alwaysAtEnd: [{ kind: 'if', id: 'guard',
        when: { kind: 'exists', value: result('first') }, then: [step('guarded-noop')], otherwise: [] }] };
    expect(validateWorkflowDefinition(workflow).issues).toEqual([]);
    const guarded = workflow.alwaysAtEnd![0]!;
    if (guarded.kind !== 'if') throw new Error('Expected the handler guard');
    const readOther = { ...step('cleanup'), input: [{ ...result('other'),
      producer: { blockId: 'other', scope: { kind: 'outer' as const, levels: 1 } } }] };
    const issues = validateWorkflowDefinition({ ...workflow,
      alwaysAtEnd: [{ ...guarded, then: [readOther] }] }).issues;
    expect(issues).toEqual([expect.objectContaining({ code: 'referenced_step_did_not_run', severity: 'warning', blockId: 'cleanup' })]);
  });
});
