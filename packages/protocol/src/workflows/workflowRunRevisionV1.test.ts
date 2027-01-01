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

  it('rewords a Run that holds a Saved Secret, but never adds or moves a secret, trigger or step', () => {
    const { block, step } = loopFixture();
    const secret = { v: 1, bindings: { API_KEY: { ref: 'happier:shared-secret:v1:key', revision: 1 } } };
    const at = (first: object, ...added: object[]) => WorkflowDefinitionV1Schema.parse({ ...accepted,
      blocks: [{ ...block, body: [{ ...step, ...first }, block.body[1]!, ...added] }] });
    const held = at({ execution: { secretReferenceOverlay: secret } });
    const document = { ...step.document, text: 'Edited' };
    expect(compareWorkflowRunDefinitionRevisionV1(held, at({ document, execution: { secretReferenceOverlay: secret } })))
      .toMatchObject({ kind: 'settings', steps: [{ blockId: 'first', instructions: 'Edited' }] });
    for (const edited of [
      at({ execution: { secretReferenceOverlay: { v: 1, bindings: { OTHER_KEY: secret.bindings.API_KEY } } } }),
      at({ document }),
      at({ execution: {} }, { ...step, id: 'added', execution: { secretReferenceOverlay: secret } }),
      { ...held, defaults: { ...held.defaults, secretReferenceOverlay: secret } },
      { ...held, triggers: [{ kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'] }] },
    ]) expect(compareWorkflowRunDefinitionRevisionV1(held, edited as typeof held)).toEqual({ kind: 'unsupported_change' });
    expect(compareWorkflowRunDefinitionRevisionV1(accepted, held)).toEqual({ kind: 'unsupported_change' });
  });

  it('refuses creating side-effect retry consent inside a running Workflow', () => {
    const { block, step } = loopFixture();
    const noConsent = { ...accepted, blocks: [{ ...block, body: [{ ...step, retry: { maxAttempts: 1 } }, block.body[1]!] }] };
    expect(compareWorkflowRunDefinitionRevisionV1(noConsent, accepted)).toEqual({ kind: 'unsupported_change' });
  });

  it('round-trips JSON literals without changing Action identity, inputs or retry consent', () => {
    const input = {
      url: { kind: 'literal', value: 'https://example.test/first' },
      body: { kind: 'literal', value: ['first', { n: 1 }] },
      reference: { kind: 'input', name: 'token' },
    };
    const at = (action: object) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'action', id: 'send', actionId: 'webhooks.call', input, ...action,
    }] });
    const original = at({});
    const changed = at({ input: { ...input, body: { kind: 'literal', value: { next: [1, null] } } } });
    const delta = compareWorkflowRunDefinitionRevisionV1(original, changed);
    expect(delta).toMatchObject({ kind: 'settings', steps: [{ kind: 'action', blockId: 'send',
      literalInputs: { body: { next: [1, null] } } }] });
    if (delta.kind !== 'settings') throw new Error('Expected the literal edit');
    expect(projectWorkflowRunDefinitionRevisionV1(original, delta.steps)).toEqual(changed);
    for (const edit of [
      { input: { ...input, extra: { kind: 'literal', value: 1 } } },
      { input: { url: input.url, body: input.body } },
      { input: { ...input, reference: { kind: 'literal', value: 'token' } } },
      { input: { ...input, body: { kind: 'input', name: 'token' } } },
      { input: { ...input, reference: { kind: 'input', name: 'elsewhere' } } },
      { actionId: 'session.stop' },
      { retry: { maxAttempts: 2, allowSideEffects: true } },
    ]) expect(compareWorkflowRunDefinitionRevisionV1(original, at(edit))).toEqual({ kind: 'unsupported_change' });
    for (const extra of [{ input: { body: 'Something else' } }, { actionId: 'session.stop' }]) {
      expect(WorkflowRunRevisionV1Schema.safeParse({ requestDigest: 'a'.repeat(43), materializedLeaves: [],
        settings: [{ kind: 'action', blockId: 'send', ...extra }] }).success).toBe(false);
    }
  });

  it('round-trips an Action timeout without rewriting its input or retry settings', () => {
    const at = (action: object) => WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'action', id: 'send', actionId: 'session.message.send',
      input: { sessionId: { kind: 'literal', value: 'lead' }, message: { kind: 'literal', value: 'Done' } }, ...action,
    }] });
    const original = at({});
    expect(compareWorkflowRunDefinitionRevisionV1(original, at({ timeoutMs: 60_000 }))).toEqual({ kind: 'settings',
      steps: [{ kind: 'action', blockId: 'send', timeoutMs: 60_000, maxAttempts: undefined }] });
  });
});
