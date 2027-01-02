import { describe, expect, it } from 'vitest';

import {
  openWorkflowRunRevisionStoredEnvelopeV1,
  sealWorkflowRunRevisionStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from './workflowStoredContentV1.js';
import { WorkflowRunRevisionV1Schema, type WorkflowRunRevisionV1 } from './workflowRunRevisionV1.js';

const binding = { v: 1, purpose: 'run_revision', accountId: 'owner', runId: 'run', revision: 1,
  recordId: 'editor-edit-1' } as const;
const revision = { requestDigest: 'A'.repeat(43), settings: [{ kind: 'step', blockId: 'test', instructions: 'Private instructions', engine: {} }],
  materializedLeaves: [] } satisfies WorkflowRunRevisionV1;

describe('Workflow Run revision custody', () => {
  it('refuses launch values and resolved Action input in a stored edit', () => {
    const leaf = { sourceKey: 'root', blockId: 'test', selection: {} };
    expect(WorkflowRunRevisionV1Schema.safeParse({ ...revision, materializedLeaves: [leaf] }).success).toBe(true);
    for (const unsafe of [
      { ...leaf, selection: { environmentVariables: { TOKEN: 'private launch value' } } },
      { ...leaf, actionInput: { token: 'private Action value' } },
      { ...leaf, admittedPresetSecretBindingsV1: { TOKEN: 'private Preset value' } },
    ]) {
      expect(WorkflowRunRevisionV1Schema.safeParse({ ...revision, materializedLeaves: [unsafe] }).success).toBe(false);
    }
  });

  it('round-trips an Agent edit in the protected content', () => {
    const runDataKey = new Uint8Array(32).fill(123);
    const agentRevision = { ...revision, agentEdited: true } as const;
    const envelope = sealWorkflowRunRevisionStoredEnvelopeV1({ mode: 'e2ee', binding, revision: agentRevision,
      runDataKey, randomBytes: length => new Uint8Array(length).fill(24) });
    expect(openWorkflowRunRevisionStoredEnvelopeV1({ mode: 'e2ee', envelope, binding, runDataKey }))
      .toEqual({ kind: 'available', content: agentRevision });
  });

  it('binds the protected edit to the Run, ordinal and the admitted editor receipt', () => {
    const runDataKey = new Uint8Array(32).fill(123);
    const envelope = sealWorkflowRunRevisionStoredEnvelopeV1({ mode: 'e2ee', binding, revision,
      runDataKey, randomBytes: length => new Uint8Array(length).fill(24) });
    expect(serializeWorkflowStoredContentEnvelopeV1(envelope)).not.toContain('Private instructions');
    expect(openWorkflowRunRevisionStoredEnvelopeV1({ mode: 'e2ee', envelope, binding, runDataKey }))
      .toEqual({ kind: 'available', content: revision });
    expect(openWorkflowRunRevisionStoredEnvelopeV1({ mode: 'e2ee', envelope,
      binding: { ...binding, recordId: 'other-editor-edit-1' }, runDataKey })).toEqual({ kind: 'bindingMismatch' });
    expect(openWorkflowRunRevisionStoredEnvelopeV1({ mode: 'e2ee', envelope,
      binding: { ...binding, revision: 2 }, runDataKey })).toEqual({ kind: 'bindingMismatch' });
    expect(openWorkflowRunRevisionStoredEnvelopeV1({ mode: 'plain', envelope, binding }))
      .toEqual({ kind: 'modeMismatch' });
  });
});
