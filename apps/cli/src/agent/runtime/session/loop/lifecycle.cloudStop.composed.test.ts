import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterAll, expect, it, onTestFinished, vi } from 'vitest';

import type { RpcHandlerContext } from '@/api/rpc/types';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';

import { runSessionLoopLifecycle } from './lifecycle';
import { createLifecycleParams } from './lifecycle.testkit';

afterAll(() => pluginReloadController.shutdown({ timeoutMs: 5_000 }));

it.each([
  { name: 'cloud accepts Stop and completes with a late answer', cloud: true, end: 'complete' },
  { name: 'cloud accepts Stop and reports cancellation', cloud: true, end: 'cancel' },
  { name: 'cloud accepts Stop and reports failure', cloud: true, end: 'fail' },
  { name: 'local agent stops immediately', cloud: false, end: 'cancel' },
] as const)('$name', async ({ cloud, end }) => {
  onTestFinished(installEmptyProjectAccountRowsHttpBoundary());
  const registry = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
      contributes: getResolvedContributionRegistry(), pluginIds: [],
    }),
  });
  onTestFinished(async () => { await registry.release(); });

  const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
  const answers: string[] = [];
  vi.mocked(base.session.enqueueAgentMessageCommitted!).mockImplementation(async (_provider, body) => {
    if (body.type === 'message' && body.message) answers.push(body.message);
    return { persisted: true, delivered: true, committedSequence: answers.length + 2 };
  });
  const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
    mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts },
  );
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
  let activeTurn: string | undefined;
  let cancelledByVendor: string | undefined;
  let sequence = 0;
  const emit = (event: object) => listener?.(AgentSessionRuntimeEventV1Schema.parse({
    ...event, sequence: ++sequence, sessionId: 'session-1', emittedAtMs: Date.now(),
  }));
  const provider: AgentSessionRuntime = {
    async send(request) {
      const { turnId } = request.delivery;
      activeTurn = turnId;
      emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
      emit({ kind: 'turn-start', turnId, startedBy: 'host' });
      (request.inputIds.includes('first-input') ? first : second).resolve(turnId);
      return { status: 'admitted' };
    },
    async cancel({ turnId }) {
      if (turnId !== activeTurn) return { status: 'notRunning' };
      cancelledByVendor = turnId;
      if (cloud) return { status: 'requested', turnId, providerStopAccepted: true };
      emit({ kind: 'turn-cancelled', turnId, cause: 'user' });
      return { status: 'requested', turnId };
    },
    watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
    dispose() {},
  };
  const unset = { value: null, updatedAtMs: 0 };
  const runtime = {
    ...createNativeAgentSessionOperations(provider, 'session-1', undefined, undefined, undefined,
      { mode: unset, model: unset, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} }, undefined,
      { context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
        cwd: '/workspace', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
        cancellation: { declared: true, cancel: provider.cancel! },
        configuration: { declared: false }, compaction: { capability: null } }),
    readSessionStartupInstructionsSupport: () => false,
  };
  const push = (localId: string, userMessageSeq: number) => queue.push(
    { text: 'Explain the change', localId, userMessageSeq }, { permissionMode: 'default' },
  );
  const terminal = () => vi.mocked(base.session.enqueueSessionTurnMutation).mock.calls
    .map(([mutation]) => mutation.action).filter(action => action === 'cancel' || action === 'complete' || action === 'fail');
  const complete = (turnId: string, text: string) => {
    emit({ kind: 'transcript-message-committed', turnId, messageId: turnId + '-answer', role: 'assistant', text });
    emit({ kind: 'turn-complete', turnId });
  };
  push('first-input', 1);
  const running = runSessionLoopLifecycle({ ...base, runtime, hookRuntime: runtime,
    session: Object.assign(base.session, { getCommittedUserMessageSeq: (id: string) => id === 'first-input' ? 1 : 10 }),
    permissionModeState: { ...base.permissionModeState, messageQueue: queue },
    deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => registerRunnerTerminationHandlers({
      process: registration.process, exit: registration.exit, onTerminate: registration.onTerminate, processLifecycleOwnership: 'caller',
    }) },
  });
  try {
    const turnId = await first.promise;
    const abort = vi.mocked(base.session.rpcHandlerManager.registerHandler).mock.calls
      .find(([method]) => method === 'abort')?.[1] as ((request: unknown, context: Partial<RpcHandlerContext>) => Promise<unknown>) | undefined;
    expect(abort).toBeDefined();
    expect(await abort!(undefined, { callerAuthority: 'present_user' })).toEqual({ requested: true });
    expect(cancelledByVendor).toBe(turnId);
    if (cloud) {
      expect(base.session.settleExplicitStopTurn).not.toHaveBeenCalled();
      expect(terminal()).toEqual([]);
      expect(answers).toEqual([]);
      // The Stop RPC has returned while the vendor still reports no end.
      if (end === 'complete') complete(turnId, 'The late answer');
      if (end === 'cancel') emit({ kind: 'turn-cancelled', turnId, cause: 'user' });
      if (end === 'fail') emit({ kind: 'turn-failed', turnId, diagnostic: { code: 'provider_request_rejected', severity: 'error' } });
    }
    await vi.waitFor(() => expect(terminal()).toEqual([end]));
    push('second-input', 10);
    complete(await second.promise, 'The next answer');
    await vi.waitFor(() => {
      expect(terminal()).toEqual([end, 'complete']);
      expect(answers.filter(text => text === 'The late answer' || text === 'The next answer'))
        .toEqual(end === 'complete' ? ['The late answer', 'The next answer'] : ['The next answer']);
    });
  } finally {
    emit({ kind: 'runtime-ended', cause: 'providerEnded', retryable: false });
    await running;
  }
});
