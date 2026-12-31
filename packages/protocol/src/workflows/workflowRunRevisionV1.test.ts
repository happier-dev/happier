import { describe, expect, it } from 'vitest';

import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { WorkflowMaterializedLeafV1Schema } from './workflowDefinitionV1.js';
import { compareWorkflowRunDefinitionRevisionV1, projectWorkflowRunDefinitionRevisionV1, projectWorkflowRunEditedLeafV1, WorkflowRunRevisionV1Schema } from './workflowRunRevisionV1.js';

const accepted = WorkflowDefinitionV1Schema.parse({
  version: 1,
  inputs: [],
  defaults: {},
  blocks: [{
    kind: 'loop', id: 'batch', repetition: { kind: 'items', execution: 'parallel', failurePolicy: 'fail_stop',
      items: { kind: 'literal', value: ['first', 'second'] } },
    body: [{
      kind: 'step', id: 'first', document: { text: 'Original', references: [], attachments: [] },
      input: [{ kind: 'item', field: 'value' }], retry: { maxAttempts: 2, allowSideEffects: true },
    }, {
      kind: 'step', id: 'second', document: { text: 'Original', references: [], attachments: [] },
    }],
  }],
});

function loopFixture() {
  const block = accepted.blocks[0];
  if (block?.kind !== 'loop') throw new Error('Expected the batch');
  const step = block.body[0];
  if (step?.kind !== 'step') throw new Error('Expected the editable step');
  return { block, step };
}

describe('accepted Workflow Run settings revisions', () => {
  it('clears omitted launch choices from the frozen leaf', () => {
    const leaf = WorkflowMaterializedLeafV1Schema.parse({
      sourceKey: '$root', blockId: 'first', kind: 'step',
      authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' }, selection: { permissionMode: 'default', profileId: 'old-profile' },
    });
    const updated = projectWorkflowRunEditedLeafV1(leaf, { sourceKey: '$root', blockId: 'first', selection: {} });
    expect(updated.selection).toMatchObject({ permissionMode: 'default' });
    expect(updated.selection).not.toHaveProperty('profileId');
  });

  it('round-trips approved settings by block id inside the original frame', () => {
    const { block, step } = loopFixture();
    const definition = { ...accepted, blocks: [{ ...block, body: [{
      ...step, document: { ...step.document, text: 'Edited' }, retry: { maxAttempts: 3, allowSideEffects: true as const },
    }, block.body[1]!] }] };
    const delta = compareWorkflowRunDefinitionRevisionV1(accepted, definition);
    expect(delta).toMatchObject({ kind: 'settings', steps: [{ blockId: step.id, kind: 'step' }] });
    if (delta.kind !== 'settings') throw new Error('Expected a settings-only revision');
    expect(projectWorkflowRunDefinitionRevisionV1(accepted, delta.steps)).toEqual(definition);
  });

  it('refuses moving a step, changing a repetition source and changing original step inputs', () => {
    const { block, step } = loopFixture();
    expect(compareWorkflowRunDefinitionRevisionV1(accepted, { ...accepted,
      blocks: [{ ...block, body: [...block.body].reverse() }] })).toEqual({ kind: 'unsupported_change' });
    expect(compareWorkflowRunDefinitionRevisionV1(accepted, { ...accepted,
      blocks: [{ ...block, body: [{ ...step, input: [] }, block.body[1]!] }] })).toEqual({ kind: 'unsupported_change' });
    if (block.repetition.kind !== 'items') throw new Error('Expected an item loop');
    expect(compareWorkflowRunDefinitionRevisionV1(accepted, { ...accepted,
      blocks: [{ ...block, repetition: { ...block.repetition, items: { kind: 'literal', value: ['different'] } } }] }))
      .toEqual({ kind: 'unsupported_change' });
  });

  it('refuses creating side-effect retry consent inside a running Workflow', () => {
    const { block, step } = loopFixture();
    const noConsent = { ...accepted, blocks: [{ ...block, body: [{ ...step, retry: { maxAttempts: 1 } }, block.body[1]!] }] };
    expect(compareWorkflowRunDefinitionRevisionV1(noConsent, accepted)).toEqual({ kind: 'unsupported_change' });
  });

  it('changes only the limits of an Action step, so the yes given at the start still covers what it does', () => {
    const at = (action: object) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'action', id: 'send', actionId: 'session.message.send',
      input: { sessionId: { kind: 'literal', value: 'lead' }, message: { kind: 'literal', value: 'Done' } }, ...action,
    }] });
    const original = at({});
    expect(compareWorkflowRunDefinitionRevisionV1(original, at({ timeoutMs: 60_000 }))).toEqual({ kind: 'settings',
      steps: [{ kind: 'action', blockId: 'send', timeoutMs: 60_000, maxAttempts: undefined }] });
    for (const changed of [
      { input: { sessionId: { kind: 'literal', value: 'lead' }, message: { kind: 'literal', value: 'Something else' } } },
      { input: { sessionId: { kind: 'literal', value: 'somebody-else' }, message: { kind: 'literal', value: 'Done' } } },
      { actionId: 'session.stop', input: { sessionId: { kind: 'literal', value: 'lead' } } },
    ]) expect(compareWorkflowRunDefinitionRevisionV1(original, at(changed))).toEqual({ kind: 'unsupported_change' });
    // The stored edit has no place for either.
    for (const extra of [{ input: { message: 'Something else' } }, { actionId: 'session.stop' }]) {
      expect(WorkflowRunRevisionV1Schema.safeParse({ requestDigest: 'a'.repeat(43), materializedLeaves: [],
        settings: [{ kind: 'action', blockId: 'send', ...extra }] }).success).toBe(false);
    }
  });
});
