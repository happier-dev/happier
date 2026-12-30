import { describe, expect, it, vi } from 'vitest';

import { answerGoalDuringTurn, isGoalAcceptedForTurnEnd } from './answerGoalDuringTurn';

describe('answerGoalDuringTurn', () => {
  it('says without a code that a waiting Goal change was lost with the Agent', async () => {
    const shown = vi.fn();
    let end!: (result: unknown) => void;
    const answer = await answerGoalDuringTurn(async onWaitsForTurn => {
      onWaitsForTurn();
      return await new Promise(resolve => { end = resolve; });
    }, shown);
    expect(isGoalAcceptedForTurnEnd(answer)).toBe(true);

    end({ ok: false, errorCode: 'native_goal_control_unavailable', error: 'native_goal_control_unavailable' });
    await vi.waitFor(() => expect(shown).toHaveBeenCalledOnce());
    expect(shown.mock.calls[0]![0]).not.toContain('native_goal_control_unavailable');
  });
});
