import { describe, expect, it } from 'vitest';
import { isAcceptedCommandExitCodeV1 } from '@happier-dev/protocol/workflows/stepActionsV1';
import { runWorkflowCodeStep } from '@/codeMode/runWorkflowCodeStep';
import {
  checkSessionAttentionRequestCurrentnessV1,
  planSessionAttentionResolutionV1,
} from './sessionAttentionResolution';

describe('PLAN-D1 Daemon Coordinator Composed Wiring (finish(no_work), code step, successExitCodes, sessionAttentionResolution)', () => {
  it('accepts command exit code 1 only when successExitCodes opts in', () => {
    expect(isAcceptedCommandExitCodeV1(0)).toBe(true);
    expect(isAcceptedCommandExitCodeV1(1)).toBe(false);
    expect(isAcceptedCommandExitCodeV1(1, [0, 1])).toBe(true);
    expect(isAcceptedCommandExitCodeV1(2, [0, 1])).toBe(false);
  });

  it('refuses kind: code on shared_server placement with a typed refusal', async () => {
    const result = await runWorkflowCodeStep({
      code: 'return { outcome: "no_work" };',
      placement: 'shared_server',
      connection: {
        search: async () => ({ tools: [] }),
        describe: async () => ({}),
        call: async () => ({ ok: true, result: null }),
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errorCode).toBe('code_step_shared_server_unsupported');
    }
  });

  it('settles stale session attention requests as skipped/stale and abstained decisions as skipped/abstain', () => {
    const stale = checkSessionAttentionRequestCurrentnessV1({
      requestId: 'req-1',
      sourceTurnId: 'turn-1',
      pendingRequests: [{ requestId: 'req-other', turnId: 'turn-2' }],
    });
    expect(stale).toEqual({
      current: false,
      settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
    });

    const abstained = planSessionAttentionResolutionV1({
      stepOutcome: { kind: 'decision', decision: { decision: 'abstain', reason: 'Needs human review' } },
      requestKind: 'permission',
      attentionKind: 'permission',
      requesterAccountId: 'acct-1',
      sessionOwnerAccountId: 'acct-1',
      approvalProfile: null,
    });
    expect(abstained).toEqual({
      kind: 'settle',
      settlement: {
        state: 'skipped',
        reason: 'abstain',
        leaveRequestOpen: true,
        detail: 'Needs human review',
      },
    });
  });
});
