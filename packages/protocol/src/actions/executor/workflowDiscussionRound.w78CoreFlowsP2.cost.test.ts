import { describe, expect, it } from 'vitest';
import { createWorkflowDiscussionRoundFixture as fixture } from '../../../testkit/workflowDiscussionRound.js';
import { executeWorkflowDiscussionRoundProjectV1 } from './workflowDiscussionRound.js';

describe('workflowDiscussionRound W78 cost contracts', () => {
  it('overlaps collection block lookup with preparationBlockId lookup instead of a sequential storage RTT waterfall', async () => {
    const f = await fixture('projector-in-if', 6);
    const round = f.rounds[2]!;
    let inFlight = 0;
    let maxInFlight = 0;

    const baseWorkflowAction = f.deps.workflowAction;
    const delayedDeps = {
      ...f.deps,
      workflowAction: async (args: Parameters<typeof baseWorkflowAction>[0]) => {
        const isInvList = args.actionId === 'workflow.run.invocations.list';
        if (isInvList) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        try {
          return await baseWorkflowAction(args);
        } finally {
          if (isInvList) inFlight -= 1;
        }
      },
    };

    const result = await executeWorkflowDiscussionRoundProjectV1(
      { collections: ['speakers'], preparationBlockId: 'context' },
      f.context(round.complete),
      delayedDeps as unknown as Parameters<typeof executeWorkflowDiscussionRoundProjectV1>[2],
    );

    expect(result).toMatchObject({
      ok: true,
      result: {
        throughSeq: 3,
        outcomeReferences: round.replies,
      },
    });
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });
});
