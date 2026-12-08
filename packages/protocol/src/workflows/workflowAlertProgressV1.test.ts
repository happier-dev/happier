import { describe, expect, it } from 'vitest';
import { applyWorkflowInvocationFactV1, WorkflowProgressEnvelopeV1Schema } from './workflowProgressV1.js';

describe('Workflow alert observation in private Run progress', () => {
  const root = WorkflowProgressEnvelopeV1Schema.parse({
    kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
    blockKind: 'root', attempt: '0', logicalInvocationRecordId: 'root-1',
  });
  const observation = {
    conditionFingerprint: 'same authored condition', signal: 'active' as const,
    lastDeliveredAt: 1_700_000_000_000, lastObservedPeriodTo: 1_700_000_100_000,
  };

  it('carries delivered state through a later normal observation without resetting delivery time', () => {
    const active = applyWorkflowInvocationFactV1(root, {
      alertConditionStates: { notify: observation },
    });
    const recovered = applyWorkflowInvocationFactV1(active, {
      alertConditionStates: { notify: { ...observation, signal: 'recovered', lastObservedPeriodTo: 1_700_000_200_000 } },
    });
    expect(recovered.alertConditionStates?.notify).toEqual({
      ...observation, signal: 'recovered', lastObservedPeriodTo: 1_700_000_200_000,
    });
    expect(WorkflowProgressEnvelopeV1Schema.parse(recovered).alertConditionStates).toEqual(recovered.alertConditionStates);
  });

  it('rejects private alert observations on a leaf progress record', () => {
    expect(() => WorkflowProgressEnvelopeV1Schema.parse({ ...root,
      invocationPath: { blockId: 'notify', scope: [] }, blockKind: 'action',
      alertConditionStates: { notify: observation },
    })).toThrow();
  });
});
