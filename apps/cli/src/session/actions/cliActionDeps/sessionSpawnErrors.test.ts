import { describe, expect, it } from 'vitest';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { completeSpawnActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { projectMachineReachSpawnRefusal, projectRequesterSessionSpawnDispatchFailure } from './sessionSpawnErrors';

describe('spawn transport refusal projection', () => {
  it('passes Home\'s typed Machine reach refusal through to the spawn Action result', () => {
    // The exact refusal Home's socket RPC admission sends for a denied Machine reach.
    const details = { rule: { kind: 'own_machine' as const } };
    const error = createRpcCallError({ error: 'Forbidden', errorCode: RPC_ERROR_CODES.MACHINE_REACH_DENIED,
      details, effectAttempted: false });
    expect(completeSpawnActionResult(projectMachineReachSpawnRefusal(error))).toEqual({ ok: false,
      errorCode: 'machine_reach_denied', error: 'machine_reach_denied', details, effectAttempted: false });
  });
  it('keeps a start whose answer was lost unknown, because the Session may be running', () => {
    expect(projectRequesterSessionSpawnDispatchFailure(createRpcCallError({ error: 'RPC target disconnected after request submission',
      errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN }))).toMatchObject({ ok: false, errorCode: 'outcome_unknown', failureCause: { phase: 'session.requester_dispatch' } });
  });
  it('leaves other RPC refusals to the spawn failure classifier', () => {
    expect(projectMachineReachSpawnRefusal(createRpcCallError({ error: 'Forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN }))).toBeNull();
  });
});
