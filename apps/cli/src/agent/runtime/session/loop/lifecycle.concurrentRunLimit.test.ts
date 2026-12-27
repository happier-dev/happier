import { expect, it, vi } from 'vitest';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { SessionTurnPublicationRejectedError } from '@/api/session/client/transport/mutations/deliverSessionTurnMutation';
import { createLifecycleParams } from './lifecycle.testkit';
import { runSessionLoopLifecycle } from './lifecycle';

it('cancels the native turn and records a usage-limit issue when Home refuses its begin', async () => {
  const base = createLifecycleParams({ runPermissionModePromptLoopFn: async () => {
    const listener = vi.mocked(base.runtime.subscribeRuntimeEvents).mock.calls[0]?.[0];
    if (!listener) throw new Error('Native event listener missing');
    listener(AgentSessionRuntimeEventV1Schema.parse({ sequence: 1, sessionId: 'session-1',
      kind: 'turn-start', turnId: 'limited-turn', startedBy: 'host', emittedAtMs: 100 }));
    await vi.waitFor(() => expect(base.runtime.cancelTurn).toHaveBeenCalledOnce());
  } });
  Object.assign(base.session, {
    awaitTurnPublication: async () => { throw new SessionTurnPublicationRejectedError({ code: 'concurrent_interactive_runs_limit' }); },
  });

  await runSessionLoopLifecycle(base);

  const mutations = vi.mocked(base.session.enqueueSessionTurnMutation!).mock.calls.map(([mutation]) => mutation);
  expect(mutations).toContainEqual(expect.objectContaining({ action: 'fail', issue: expect.objectContaining({
    source: 'usage_limit', failureCause: expect.objectContaining({ code: 'concurrent_interactive_runs_limit' }),
  }) }));
});

it('records one failure for the refused turn, however often the refusal is reported', async () => {
  const refusal = new SessionTurnPublicationRejectedError({ code: 'concurrent_interactive_runs_limit' });
  const base = createLifecycleParams({ runPermissionModePromptLoopFn: async (loop) => {
    const listener = vi.mocked(base.runtime.subscribeRuntimeEvents).mock.calls[0]?.[0];
    if (!listener) throw new Error('Native event listener missing');
    listener(AgentSessionRuntimeEventV1Schema.parse({ sequence: 1, sessionId: 'session-1',
      kind: 'turn-start', turnId: 'limited-turn', startedBy: 'host', emittedAtMs: 100 }));
    await vi.waitFor(() => expect(base.runtime.cancelTurn).toHaveBeenCalledOnce());
    // The Agent's own send waits for the same publication and hands the same refusal to the prompt loop.
    await loop.onPromptFailure?.(refusal);
    for (let settled = 0; settled < 20; settled++) await new Promise(resolve => setImmediate(resolve));
  } });
  // A full Home refuses every begin; a runaway ends here instead of with the test's memory.
  let refusals = 0;
  Object.assign(base.session, { awaitTurnPublication: () => ++refusals > 5 ? new Promise(() => undefined) : Promise.reject(refusal) });

  await runSessionLoopLifecycle(base);

  const turns = vi.mocked(base.session.enqueueSessionTurnMutation!).mock.calls.map(([mutation]) => mutation)
    .filter(mutation => mutation.action === 'begin' || mutation.action === 'fail');
  expect(turns.map(mutation => [mutation.action, 'turnId' in mutation && mutation.turnId]))
    .toEqual([['begin', 'limited-turn'], ['fail', 'limited-turn']]);
});
