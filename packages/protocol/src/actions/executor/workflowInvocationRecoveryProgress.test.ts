import { describe, expect, it } from 'vitest';
import { applyWorkflowInvocationFactV1, createWorkflowRunUsageAccumulatorV1, WorkflowProgressEnvelopeV1Schema } from '../../workflows/workflowProgressV1.js';
import { createRecoveredWorkflowInvocationProgress } from './workflowInvocationRecoveryProgress.js';

describe('Workflow invocation recovery progress', () => {
  it.each([
    { name: 'without a usage report', retryUsage: undefined, total: undefined },
    { name: 'with its own usage report', retryUsage: { inputTokens: 7, outputTokens: 3, costUsd: 0.125 },
      total: { inputTokens: 27, outputTokens: 13, costUsd: 0.375 } },
  ])('accounts for a finished retry $name', ({ retryUsage, total }) => {
    const priorUsage = { inputTokens: 20, outputTokens: 10, costUsd: 0.25 };
    const prior = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', blockKind: 'step',
      invocationPath: { blockId: 'work', scope: [] }, attempt: '0',
      logicalInvocationRecordId: '33333333-3333-4333-8333-333333333333',
      execution: { kind: 'session', sessionId: 'session', localInputId: 'failed-input' },
      reason: { code: 'workspace_unavailable' },
      usage: priorUsage,
    });
    const retry = createRecoveredWorkflowInvocationProgress({
      prior, priorRecordId: prior.logicalInvocationRecordId, attempt: '1',
      input: { kind: 'original' }, conversation: 'same_conversation',
    });
    const finished = applyWorkflowInvocationFactV1(retry, {
      execution: { kind: 'session', sessionId: 'session', localInputId: 'retry-input' },
      result: 'Done',
      ...(retryUsage === undefined ? {} : { usage: retryUsage }),
    });
    const usage = createWorkflowRunUsageAccumulatorV1();
    usage.add(prior);
    expect(usage.read()).toEqual(priorUsage);
    usage.add(finished);
    expect(usage.read()).toEqual(total);
    expect(finished.usage).toEqual(retryUsage);
    expect(retry).not.toHaveProperty('usage');
  });

  it('restores original no-input Agent work without inventing authored input or losing the conversation choice', () => {
    // The coordinator deliberately persists no authored input for inputMode:none.
    const prior = WorkflowProgressEnvelopeV1Schema.parse({
      kind: 'happier.workflow-progress.v1', blockKind: 'step',
      invocationPath: { blockId: 'after-loss', scope: [] }, attempt: '0',
      logicalInvocationRecordId: '33333333-3333-4333-8333-333333333333',
      reason: { code: 'workspace_unavailable' },
    });
    const restored = createRecoveredWorkflowInvocationProgress({
      prior, priorRecordId: prior.logicalInvocationRecordId, attempt: '1',
      input: { kind: 'original' }, conversation: 'fresh_agent',
    });
    expect(restored).toMatchObject({
      attempt: '1', previousAttemptRecordId: prior.logicalInvocationRecordId,
      recovery: { conversation: 'fresh_agent', input: { kind: 'original' } },
    });
    expect(restored).not.toHaveProperty('input');
    expect(restored).not.toHaveProperty('reason');
  });
});
