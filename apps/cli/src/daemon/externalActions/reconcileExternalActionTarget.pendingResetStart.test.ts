import { expect, it } from 'vitest';

import { reconcileExternalActionTarget } from './reconcileExternalActionTarget';

it('preserves the exact Session address for an HTTP cancellation of a Pending reset hold', () => {
  const target = { kind: 'session', sessionId: 'stopped-session' } as const;
  const request = {
    actionId: 'session.pending.resetStart.cancel',
    rawInput: { sessionId: target.sessionId, localId: 'held-message' },
    target,
    currentMachineId: 'receiving-machine',
    context: { surface: 'api' },
  } as const;

  expect(reconcileExternalActionTarget(request)).toMatchObject({ kind: 'ready', target });
  expect(reconcileExternalActionTarget({ ...request, rawInput: { ...request.rawInput, sessionId: 'another-session' } }))
    .toMatchObject({ kind: 'rejected', execution: { errorCode: 'target_not_local' } });
});
