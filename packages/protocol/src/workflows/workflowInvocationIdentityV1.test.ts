import { describe, expect, it } from 'vitest';
import {
  deriveMachineSetupCombinedRunIdV1,
  deriveWorkflowObservationTriggerIdentityV1,
  deriveWorkflowReplacementId,
  readWorkflowStartRunIdV1,
} from './workflowInvocationIdentityV1.js';

describe('Machine Setup combined Run identity', () => {
  const root = { homeId: 'home', accountId: 'requester', requestId: 'signed-root' };
  const reviewedChild = { role: 'reviewed-setup', inputDigest: 'reviewed-input-digest' };

  it('retains the incumbent direct Setup Run identity', () => {
    expect(deriveMachineSetupCombinedRunIdV1(root)).toBe(
      deriveWorkflowReplacementId(['machines.setup.apply', root.homeId, root.accountId, root.requestId]));
  });

  it('binds a reviewed child Run to its original root and exact reviewed operand', () => {
    const child = { ...root, reviewedChild };
    const runId = deriveMachineSetupCombinedRunIdV1(child);
    expect(deriveMachineSetupCombinedRunIdV1({ ...root, reviewedChild: { ...reviewedChild } })).toBe(runId);
    for (const sibling of [
      root,
      { ...child, requestId: 'another-signed-root' },
      { ...child, accountId: 'another-requester' },
      { ...child, homeId: 'another-home' },
      { ...child, reviewedChild: { ...reviewedChild, role: 'another-setup-role' } },
      { ...child, reviewedChild: { ...reviewedChild, inputDigest: 'another-reviewed-input-digest' } },
    ]) expect(deriveMachineSetupCombinedRunIdV1(sibling)).not.toBe(runId);
  });
});

describe('signed Before/After Run identity', () => {
  it('reuses one Run for a replay and changes the Run for a new press, Account or Home', () => {
    const binding = { actionId: 'review.tryIt.compare.start', serverIdentityId: 'home', accountId: 'guest', requestId: 'press-1' };
    const runId = deriveWorkflowReplacementId([binding.actionId, binding.serverIdentityId, binding.accountId, binding.requestId]);
    expect(readWorkflowStartRunIdV1(binding)).toBe(runId);
    expect(readWorkflowStartRunIdV1({ ...binding })).toBe(runId);
    for (const other of [{ ...binding, requestId: 'press-2' }, { ...binding, accountId: 'owner' }, { ...binding, serverIdentityId: 'other-home' }]) {
      expect(readWorkflowStartRunIdV1(other)).toEqual(expect.any(String));
      expect(readWorkflowStartRunIdV1(other)).not.toBe(runId);
    }
    expect(readWorkflowStartRunIdV1({ ...binding, actionId: 'workflow.run.start' }, 'declared')).toBe('declared');
  });
});

describe('Workflow observation trigger identity', () => {
  it('retains the direct identity when no eventRef is scoped', () => {
    expect(deriveWorkflowObservationTriggerIdentityV1('bob', 'req-1')).toEqual({
      automationId: deriveWorkflowReplacementId(['workflow.trigger.add', 'bob', 'req-1', 'automation']),
      triggerId: deriveWorkflowReplacementId(['workflow.trigger.add', 'bob', 'req-1', 'trigger']),
    });
  });

  it('derives distinct, deterministic identities per eventRef under a single Action request', () => {
    const failedRef = { pluginId: 'happier.machine.services', localId: 'deployment-failed' };
    const succeededRef = { pluginId: 'happier.machine.services', localId: 'deployment-succeeded' };
    const failed = deriveWorkflowObservationTriggerIdentityV1('bob', 'link-req-1', failedRef);
    const succeeded = deriveWorkflowObservationTriggerIdentityV1('bob', 'link-req-1', succeededRef);

    expect(failed.automationId).not.toBe(succeeded.automationId);
    expect(failed.triggerId).not.toBe(succeeded.triggerId);
    expect(deriveWorkflowObservationTriggerIdentityV1('bob', 'link-req-1', { ...failedRef })).toEqual(failed);
    expect(deriveWorkflowObservationTriggerIdentityV1('bob', 'link-req-1', { ...succeededRef })).toEqual(succeeded);
  });
});
