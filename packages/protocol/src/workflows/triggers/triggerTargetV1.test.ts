import { describe, expect, it } from 'vitest';

import { readTriggerTargetV1 } from './triggerTargetV1.js';

const workflowDefinitionId = 'c454d847-43a8-4865-a802-79db26dccba0';
const owner = { kind: 'account', accountId: 'owner-account' } as const;
const context = { executionTarget: { kind: 'session' } };
const boundContext = { ...context, workflowTarget: { workflowDefinitionId, owner } };

describe('saved Workflow Trigger selection', () => {
  it('carries the saved Workflow and its owner into admission', () => {
    expect(readTriggerTargetV1({ workflowDefinitionId }, boundContext)).toEqual({
      kind: 'available', target: { kind: 'workflow', ref: workflowDefinitionId }, expectedOwner: owner,
    });
  });

  it('uses the saved lifetime Session and accepts definitions saved before it was recorded', () => {
    const automation = { workflowDefinitionId, scopeSessionId: 'session-one' };
    const saved = { ...boundContext, scopeSessionId: 'session-one' };
    const available = { kind: 'available', target: { kind: 'workflow', ref: workflowDefinitionId }, expectedOwner: owner };
    expect(readTriggerTargetV1(automation, boundContext)).toEqual(available);
    expect(readTriggerTargetV1(automation, saved)).toEqual(available);
    expect(readTriggerTargetV1({ ...automation, scopeSessionId: 'session-two' }, saved))
      .toEqual({ kind: 'unavailable', code: 'source_unavailable' });
    expect(readTriggerTargetV1({ workflowDefinitionId }, saved))
      .toEqual({ kind: 'unavailable', code: 'source_unavailable' });
  });

  it('asks the person to save a retained reference before execution', () => {
    expect(readTriggerTargetV1({ workflowDefinitionId }, context)).toEqual({
      kind: 'unavailable', code: 'workflow_trigger_target_save_required',
    });
  });

  it('requires the selected Workflow to match the saved reference', () => {
    expect(readTriggerTargetV1({ workflowDefinitionId: '4957a255-602d-4c50-93f5-b810351123d4' }, boundContext))
      .toEqual({ kind: 'unavailable', code: 'source_unavailable' });
  });
});
