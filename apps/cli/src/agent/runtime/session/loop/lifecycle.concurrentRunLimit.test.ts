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
