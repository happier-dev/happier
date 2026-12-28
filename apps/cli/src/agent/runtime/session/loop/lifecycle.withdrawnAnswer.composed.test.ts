import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterAll, expect, it, onTestFinished, vi } from 'vitest';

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
  { name: 'only committed answer, then Stop', earlier: false, stop: true, finalAssistantMessageSeq: null },
  { name: 'earlier answer and committed half, then Stop', earlier: true, stop: true, finalAssistantMessageSeq: 2 },
  { name: 'streamed half, then a completed tool-only attempt', earlier: false, stop: false, finalAssistantMessageSeq: null },
])('anchors only surviving assistant text after withdrawal ($name)', async ({ earlier, stop, finalAssistantMessageSeq }) => {
  onTestFinished(installEmptyProjectAccountRowsHttpBoundary());
  const registry = await pluginReloadController.acquireRuntimeRegistry({
    resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({
      contributes: getResolvedContributionRegistry(), pluginIds: [],
    }),
  });
  onTestFinished(async () => { await registry.release(); });
  const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
  const rows = new Map<string, { seq: number; body: Parameters<NonNullable<typeof base.session.enqueueAgentMessageCommitted>>[1] }>();
  vi.mocked(base.session.enqueueAgentMessageCommitted!).mockImplementation(async (_provider, body, options) => {
    if (!options?.localId) throw new Error('A durable transcript row requires its local identity');
    const seq = rows.get(options.localId)?.seq ?? rows.size + 2;
    rows.set(options.localId, { seq, body });
    return { persisted: true, delivered: true, committedSequence: seq };
  });
  const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
    (mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts },
  );
  queue.push({ text: 'Explain the change', localId: 'retry-input', userMessageSeq: 1 }, { permissionMode: 'default' });
  let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
  const provider: AgentSessionRuntime = {
    async send(request) {
      const { turnId } = request.delivery;
      const commit = (messageId: string, text: string) => ({ kind: 'transcript-message-committed', turnId, messageId, role: 'assistant', text });
      let sequence = 0;
      for (const event of [
        { kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery },
        { kind: 'turn-start', turnId, startedBy: 'host' },
        ...(earlier ? [commit('earlier', 'An earlier real answer.')] : []),
        stop ? commit('abandoned', 'An abandoned half') : {
          kind: 'message-delta', turnId, messageId: 'abandoned', channel: 'assistant', text: 'An abandoned half',
        },
        { kind: 'transcript-message-retracted', turnId, messageIds: ['abandoned'] },
        ...(stop ? [{ kind: 'turn-cancelled', turnId, cause: 'user' }] : [
          { kind: 'tool-call', turnId, toolCallId: 'read-call', toolName: 'Read', input: { filePath: '/workspace/item' } },
          { kind: 'turn-complete', turnId },
        ]),
        { kind: 'runtime-ended', cause: 'providerEnded', retryable: false },
      ]) {
        if (stop && event.kind === 'transcript-message-retracted') {
          await vi.waitFor(() => expect([...rows.values()].map(({ body }) => body))
            .toContainEqual({ type: 'message', message: 'An abandoned half' }));
        }
        listener?.(AgentSessionRuntimeEventV1Schema.parse({ sequence: ++sequence, ...event, sessionId: 'session-1', emittedAtMs: Date.now() }));
      }
      return { status: 'admitted' };
    },
    watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
    dispose() {},
  };
  const unset = { value: null, updatedAtMs: 0 };
  const runtime = { ...createNativeAgentSessionOperations(provider, 'session-1', undefined, undefined, undefined,
    { mode: unset, model: unset, permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {} }, undefined,
    { context: { signal: new AbortController().signal } as AgentSessionRuntimeContext,
      cwd: '/workspace', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null } }),
    readSessionStartupInstructionsSupport: () => false,
  };
  await runSessionLoopLifecycle({ ...base, runtime, hookRuntime: runtime,
    session: { ...base.session, getCommittedUserMessageSeq: (id) => id === 'retry-input' ? 1 : null },
    permissionModeState: { ...base.permissionModeState, messageQueue: queue },
    deps: { ...base.deps, registerRunnerTerminationHandlersFn: (registration) => registerRunnerTerminationHandlers({
      process: registration.process, exit: registration.exit, onTerminate: registration.onTerminate, processLifecycleOwnership: 'caller',
    }) },
  });
  expect([...rows.values()].map(({ body }) => body).filter(body => body.type === 'message')).toEqual([
    ...(earlier ? [{ type: 'message', message: 'An earlier real answer.' }] : []),
    { type: 'message', message: '' },
  ]);
  expect(base.session.enqueueSessionTurnMutation).toHaveBeenCalledWith(expect.objectContaining({
    action: stop ? 'append_transcript_anchors' : 'complete',
    transcriptAnchors: expect.objectContaining({ startUserMessageSeq: 1, finalAssistantMessageSeq }),
  }));
  expect(base.session.enqueueSessionTurnMutation).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'fail' }));
});
