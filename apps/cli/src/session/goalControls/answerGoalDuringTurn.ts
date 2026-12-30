const ACCEPTED_FOR_TURN_END = { status: 'acceptedForTurnEnd' } as const;

export function isGoalAcceptedForTurnEnd(value: unknown): boolean {
  return value === ACCEPTED_FOR_TURN_END;
}

/**
 * Answers a Goal control at once when it has to wait for the running turn: the Agent may be calling from
 * inside that turn. Its later failure has no caller left, so it is shown in the Session.
 */
export async function answerGoalDuringTurn(
  run: (onWaitsForTurn: () => void) => unknown,
  showLateFailure: (message: string) => void,
): Promise<unknown> {
  let accepted = false;
  let accept!: () => void;
  const waits = new Promise<typeof ACCEPTED_FOR_TURN_END>(resolve => {
    accept = () => {
      accepted = true;
      resolve(ACCEPTED_FOR_TURN_END);
    };
  });
  const settled = Promise.resolve().then(() => run(accept));
  void settled.then(readFailure, () => 'action_failed').then(code => {
    if (accepted && code) showLateFailure(code === 'native_goal_turn_stopped'
      ? 'The goal was not started because the turn was stopped.'
      : code === 'native_goal_control_unavailable'
      ? 'The goal was not changed because the Agent stopped before its turn ended.'
      : `The goal change accepted during the turn did not take effect (${code}).`);
  });
  return await Promise.race([settled, waits]);
}

function readFailure(result: unknown): string | null {
  if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== false) return null;
  return 'errorCode' in result && typeof result.errorCode === 'string' ? result.errorCode : 'action_failed';
}
