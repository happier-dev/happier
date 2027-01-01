import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent, AgentSessionSubagentObservation, AgentSessionSubagentObservationPublisher } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { DisposableCodexAppServerClient } from './client.js';
import { createCodexNativeEventFixture } from './client.test-support.js';
import type { CodexAppServerEvent } from './core.js';
import type { CodexCodeModePreference } from './config/overrides.js';
import { createCodexNativeAppServerSessionRuntime } from './native.js';
import { createCodexAppServerRuntime, startCodexAppServerRuntime, waitForCodexAppServerRuntimeTurnCompletion } from './runtime.js';

// Codex 0.160.0's generated v2 schema: thread provenance and turn status/error.
// Only the provider JSON-RPC transport and host publication boundary are replaced.
function fixture(
  codeModePreference?: CodexCodeModePreference,
  ui?: AgentSessionRuntimeContext['services']['interactions'],
  observationPending?: Promise<void>,
  appServerEndpoint?: string,
  ownedAppServerExit?: Promise<PluginProcessResult['termination']>,
  disposeOwnedAppServer?: () => Promise<void>,
) {
  const handlers = new Map<string, (params: unknown) => void | Promise<void>>();
  const requestHandlers = new Map<string, (params: unknown, message: Readonly<{ id?: unknown }>) => unknown>();
  const observations: AgentSessionSubagentObservation[] = [];
  const events: CodexAppServerEvent[] = [];
  const nativeEvents: AgentSessionRuntimeEvent[] = [];
  const nativeReceipts = createCodexNativeEventFixture();
  const requests: Array<{ method: string; params: unknown }> = [];
  const disposeClient = vi.fn(async (): Promise<void> => {});
  type ExitListener = Parameters<DisposableCodexAppServerClient['onExit']>[0];
  const exitListeners = new Set<ExitListener>();
  const client: DisposableCodexAppServerClient = {
    onNativeEvent: nativeReceipts.onNativeEvent,
    launchFeatures: { realtimeConversationAdvertised: false },
    async request(method, params) {
      requests.push({ method, params });
      if (method === 'thread/start') return { thread: { id: 'parent' } };
      if (method === 'turn/start') return { turn: { id: 'parent-turn' } };
      return {};
    },
    notify: async () => {},
    registerNotificationHandler(method, handler) { handlers.set(method, handler); return () => handlers.delete(method); },
    registerRequestHandler(method, handler) { requestHandlers.set(method, handler); return () => requestHandlers.delete(method); },
    onExit(listener) { exitListeners.add(listener); return () => { exitListeners.delete(listener); }; },
    dispose: disposeClient,
  };
  const subagents = { observe: vi.fn(async (input: AgentSessionSubagentObservation) => {
    observations.push(input);
    await observationPending;
    return { id: input.observationId, parentSessionId: 'session', status: input.status, updatedAtMs: 1 };
  }) } satisfies AgentSessionSubagentObservationPublisher;
  const runtime = createCodexAppServerRuntime({
    happierSessionId: 'session', directory: '/workspace',
    codeModePreference,
    appServerEndpoint,
    host: { baseProcessEnv: {}, logger: { debug: vi.fn(), warn: vi.fn() }, createClient: async () => client, subagents,
      ...(ownedAppServerExit ? { waitForOwnedAppServerExit: () => ownedAppServerExit,
        dispose: disposeOwnedAppServer ?? (async () => { await ownedAppServerExit; }) } : {}), ...(ui ? { ui } : {}) },
  });
  runtime.events.subscribe((event) => events.push(event));
  const session = createCodexNativeAppServerSessionRuntime(runtime, 'session');
  session.watch((event) => nativeEvents.push(AgentSessionRuntimeEventSchema.parse(event)));
  return { runtime, session, events, nativeEvents, observations, requests, disposeClient,
    exit(result: Parameters<ExitListener>[0]) { for (const listener of exitListeners) listener(result); },
    /** The notification has arrived; its queued handler has not run yet. */
    receive: (method: string, params: unknown) => nativeReceipts.publish(method, params),
    async ask(method: string, params: unknown, id: string) {
      nativeReceipts.publish(method, params);
      return await requestHandlers.get(method)?.(params, { id });
    },
    async notify(method: string, params: unknown) { nativeReceipts.publish(method, params); await handlers.get(method)?.(params); } };
}

describe('managed Codex native children', () => {
  it('asks the person for a known child and answers that child, never a foreign thread', async () => {
    const asked: Array<Readonly<{ toolCallId?: string; input: unknown; signal?: AbortSignal; answer(status: 'approved' | 'declined'): void }>> = [];
    const requestApproval: AgentSessionRuntimeContext['services']['interactions']['requestApproval'] = (request, options) => new Promise(resolve => {
      if (request.subject.kind !== 'tool') throw new Error('Expected a tool approval');
      const requestId = `approval-${asked.length}`;
      options?.signal?.addEventListener('abort', () => resolve({ requestId, kind: 'approval', status: 'requesterAborted' }));
      asked.push({ toolCallId: request.subject.toolCallId, input: request.subject.input, signal: options?.signal,
        answer: status => resolve({ requestId, kind: 'approval', status, ...(status === 'approved' ? { persistence: 'once' as const } : {}) }) });
    });
    const f = fixture(undefined, { requestApproval } as AgentSessionRuntimeContext['services']['interactions']);
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
      // Its request can arrive while an earlier notification still holds the queue.
      f.receive('thread/started', { thread: { id: 'grandchild', parentThreadId: 'child' } });
      await f.notify('thread/started', { thread: { id: 'foreign', parentThreadId: 'other' } });
      const command = (threadId: string) => f.ask('item/commandExecution/requestApproval',
        { threadId, turnId: 'work', itemId: `command-${threadId}`, command: `run ${threadId}` }, `rpc-${threadId}`);
      await expect(command('foreign')).resolves.toEqual({ decision: 'decline' });
      await expect(command('unknown')).resolves.toEqual({ decision: 'decline' });
      expect(asked).toHaveLength(0);

      const child = command('child');
      const grandchild = command('grandchild');
      const resolvedElsewhere = command('child');
      expect(asked.map(({ toolCallId, input }) => ({ toolCallId, input }))).toEqual([
        { toolCallId: 'command-child', input: { command: 'run child' } },
        { toolCallId: 'command-grandchild', input: { command: 'run grandchild' } },
        { toolCallId: 'command-child', input: { command: 'run child' } },
      ]);
      asked[1]!.answer('declined');
      asked[0]!.answer('approved');
      await expect(child).resolves.toEqual({ decision: 'accept' });
      await expect(grandchild).resolves.toEqual({ decision: 'decline' });
      await f.notify('serverRequest/resolved', { threadId: 'child', requestId: 'rpc-child' });
      expect(asked[2]!.signal?.aborted).toBe(true);
      await expect(resolvedElsewhere).resolves.toEqual({ decision: 'cancel' });
    } finally { await f.runtime.dispose(); }
  });

  it("shows a child's file change in its question after another turn has ended", async () => {
    const inputs: unknown[] = [];
    const requestApproval: AgentSessionRuntimeContext['services']['interactions']['requestApproval'] = async request => {
      if (request.subject.kind === 'tool') inputs.push(request.subject.input);
      return { requestId: 'approval', kind: 'approval', status: 'declined' };
    };
    const f = fixture(undefined, { requestApproval } as AgentSessionRuntimeContext['services']['interactions']);
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      for (const id of ['child', 'sibling']) await f.notify('thread/started', { thread: { id, parentThreadId: 'parent' } });
      await f.notify('turn/started', { threadId: 'sibling', turn: { id: 'sibling-work' } });
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'work' } });
      await f.notify('item/started', { threadId: 'child', turnId: 'work', item: { id: 'edit', type: 'fileChange',
        changes: [{ path: 'src/a.ts', kind: { type: 'add' }, diff: 'a' }] } });
      await f.notify('turn/completed', { threadId: 'sibling', turn: { id: 'sibling-work', status: 'completed' } });
      await f.ask('item/fileChange/requestApproval', { threadId: 'child', turnId: 'work', itemId: 'edit' }, 'rpc-edit');
      expect(inputs).toHaveLength(1);
      expect(JSON.stringify(inputs[0])).toContain('src/a.ts');
    } finally { await f.runtime.dispose(); }
  });

  it('stops the selected live child after the answer while its sibling keeps working', async () => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      for (const [id, parentThreadId] of [['child', 'parent'], ['sibling', 'parent'], ['foreign', 'other']]) {
        await f.notify('thread/started', { thread: { id, parentThreadId } });
        await f.notify('turn/started', { threadId: id, turn: { id: 'work' } });
      }
      await f.notify('item/agentMessage/delta', { threadId: 'child', turnId: 'work', itemId: 'live', delta: 'Visible progress' });
      const child = f.nativeEvents.find(event => event.kind === 'tool-call' && event.toolName === 'SubAgent');
      if (child?.kind !== 'tool-call') throw new Error('Missing child transcript anchor');
      expect(f.nativeEvents).toContainEqual(expect.objectContaining({ kind: 'message-delta', sidechainId: 'child', text: 'Visible progress' }));
      const activity = () => f.nativeEvents.findLast(event => event.kind === 'runtime-activity-snapshot');
      expect(activity()).toMatchObject({ state: 'active', activeCount: 2 });
      await f.notify('turn/completed', { threadId: 'parent', turn: { id: 'parent-turn', status: 'completed' } });
      await waitForCodexAppServerRuntimeTurnCompletion(f.runtime);
      expect(activity()).toMatchObject({ state: 'active', activeCount: 2 });
      const stop = f.session.controlNativeSubagent;
      expect(stop).toBeTypeOf('function');
      if (!stop) throw new Error('Missing native child control');
      await expect(stop({ toolId: JSON.stringify(['foreign', 'work']), command: { kind: 'stop' } }))
        .resolves.toEqual({ status: 'not_running' });
      await expect(stop({ toolId: child.toolCallId, command: { kind: 'steer', text: 'Change direction' } }))
        .resolves.toEqual({ status: 'unsupported' });
      await expect(stop({ toolId: child.toolCallId, command: { kind: 'stop' } }))
        .resolves.toEqual({ status: 'requested' });
      expect(f.requests.filter(request => request.method === 'turn/interrupt')).toEqual([
        { method: 'turn/interrupt', params: { threadId: 'child', turnId: 'work' } },
      ]);
      await f.notify('turn/completed', { threadId: 'child', turn: { id: 'work', status: 'interrupted' } });
      await expect(stop({ toolId: child.toolCallId, command: { kind: 'stop' } }))
        .resolves.toEqual({ status: 'not_running' });
      expect(activity()).toMatchObject({ state: 'active', activeCount: 1 });
      await f.notify('turn/completed', { threadId: 'sibling', turn: { id: 'work', status: 'completed' } });
      expect(activity()).toMatchObject({ state: 'idle', activeCount: 0 });
      expect(f.observations.filter(observation => observation.status !== 'running')).toMatchObject([
        { groupId: 'child', status: 'aborted' },
        { groupId: 'sibling', status: 'completed' },
      ]);
      expect(f.nativeEvents).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'host-turn' }));
    } finally { await f.runtime.dispose(); }
  });

  it('keeps a helper active through a failed foreground turn and releases it after its own failed turn', async () => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'work' } });
      const foreground = waitForCodexAppServerRuntimeTurnCompletion(f.runtime);
      const foregroundFailed = expect(foreground).rejects.toBeInstanceOf(Error);
      await f.notify('turn/completed', {
        threadId: 'parent', turn: { id: 'parent-turn', status: 'failed', error: { message: 'Foreground failed' } },
      });
      await foregroundFailed;
      const activity = () => f.nativeEvents.findLast(event => event.kind === 'runtime-activity-snapshot');
      expect(activity()).toMatchObject({ state: 'active', activeCount: 1 });
      await f.notify('error', { threadId: 'child', turnId: 'work', error: { message: 'Helper failed' }, willRetry: false });
      expect(activity()).toMatchObject({ state: 'active', activeCount: 1 });
      await f.notify('turn/completed', {
        threadId: 'child', turn: { id: 'work', status: 'failed', error: { message: 'Helper failed' } },
      });
      expect(activity()).toMatchObject({ state: 'idle', activeCount: 0 });
      expect(f.observations).toContainEqual(expect.objectContaining({ groupId: 'child', status: 'failed' }));
    } finally { await f.runtime.dispose(); }
  });

  it.each(['owned process exit', 'owned socket loss followed by process exit', 'ambiguous stdio exit', 'whole Session Stop', 'detached connection loss'] as const)(
    'publishes only provable helper activity on %s', async end => {
      const detached = end === 'detached connection loss';
      const shared = end === 'owned socket loss followed by process exit';
      const ambiguous = end === 'ambiguous stdio exit';
      const processExit = Promise.withResolvers<PluginProcessResult['termination']>();
      const f = fixture(undefined, undefined, undefined,
        detached || shared ? 'unix:///codex.sock' : undefined, shared ? processExit.promise : undefined);
      try {
        await startCodexAppServerRuntime(f.runtime);
        await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
        await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
        await f.notify('turn/started', { threadId: 'child', turn: { id: 'work' } });
        await f.notify('turn/completed', { threadId: 'parent', turn: { id: 'parent-turn', status: 'completed' } });
        await waitForCodexAppServerRuntimeTurnCompletion(f.runtime);
        const activity = () => f.nativeEvents.flatMap(event => event.kind === 'runtime-activity-snapshot'
          ? [{ state: event.state, activeCount: event.activeCount }] : []);
        if (end === 'whole Session Stop') {
          const refused = new Error('App-server process is still running');
          f.disposeClient.mockRejectedValueOnce(refused);
          await expect(f.session.dispose('session_closed')).rejects.toBe(refused);
          expect(activity()).toEqual([{ state: 'active', activeCount: 1 }]);
          await f.session.dispose('session_closed');
        } else {
          if (ambiguous) f.disposeClient.mockImplementationOnce(async () => { await processExit.promise; });
          f.exit({ exitCode: detached || shared || ambiguous ? null : 23, signal: null });
          expect(f.nativeEvents).toContainEqual(expect.objectContaining({ kind: 'runtime-ended' }));
        }
        if (shared || ambiguous) {
          expect(activity()).toEqual([{ state: 'active', activeCount: 1 }]);
          processExit.resolve({ observed: { kind: 'exit', exitCode: 23 }, requestedBy: { kind: 'none' } });
          await vi.waitFor(() => expect(f.nativeEvents.slice(-2)).toMatchObject([
            { kind: 'runtime-ended' },
            { kind: 'runtime-activity-snapshot', state: 'idle', activeCount: 0 },
          ]));
        }
        expect(activity()).toEqual(detached ? [] : [{ state: 'active', activeCount: 1 }, { state: 'idle', activeCount: 0 }]);
      } finally {
        processExit.resolve({ observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'dispose' } });
        await f.runtime.dispose();
      }
    },
  );

  it('ends the Session after losing its owned socket even when release fails and the helper exit is unknown', async () => {
    const processExit = Promise.withResolvers<PluginProcessResult['termination']>();
    const release = Promise.withResolvers<void>();
    const disposeOwnedAppServer = vi.fn()
      .mockImplementationOnce(() => release.promise)
      .mockImplementation(async () => { await processExit.promise; });
    const f = fixture(undefined, undefined, undefined, 'unix:///codex.sock', processExit.promise, disposeOwnedAppServer);
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'work' } });
      await f.notify('turn/completed', { threadId: 'parent', turn: { id: 'parent-turn', status: 'completed' } });
      await waitForCodexAppServerRuntimeTurnCompletion(f.runtime);

      f.exit({ exitCode: null, signal: null });
      await vi.waitFor(() => expect(disposeOwnedAppServer).toHaveBeenCalledTimes(1));
      expect(f.nativeEvents).toContainEqual(expect.objectContaining({
        kind: 'runtime-ended', cause: 'providerEnded',
      }));
      release.reject(new Error('App-server process is still running'));
      await release.promise.catch(() => undefined);
      expect(f.nativeEvents.filter(event => event.kind === 'runtime-ended')).toHaveLength(1);
      expect(f.nativeEvents.filter(event => event.kind === 'runtime-activity-snapshot')).toMatchObject([
        { state: 'active', activeCount: 1 },
      ]);
    } finally {
      processExit.resolve({ observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'dispose' } });
      await f.runtime.dispose().catch(() => undefined);
    }
  });

  it.each(['completed', 'interrupted'] as const)('settles an outstanding child command after a %s turn', async status => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      const child = { threadId: 'child', turnId: 'work' };
      const sibling = { threadId: 'sibling', turnId: 'work' };
      const command = { type: 'commandExecution', id: 'command', command: 'run a background command', source: 'agent' };
      for (const scope of [child, sibling]) {
        await f.notify('thread/started', { thread: { id: scope.threadId, parentThreadId: 'parent' } });
        await f.notify('turn/started', { threadId: scope.threadId, turn: { id: scope.turnId, status: 'inProgress' } });
        await f.notify('item/started', { ...scope, item: { ...command, status: 'inProgress' } });
      }
      const anchor = f.nativeEvents.find(event => event.kind === 'tool-call' && event.toolName === 'SubAgent');
      if (anchor?.kind !== 'tool-call') throw new Error('Missing child transcript anchor');
      if (status === 'interrupted') {
        await expect(f.session.controlNativeSubagent?.({ toolId: anchor.toolCallId, command: { kind: 'stop' } }))
          .resolves.toEqual({ status: 'requested' });
      }
      await f.notify('turn/completed', { threadId: child.threadId, turn: { id: child.turnId, status } });
      const late = { ...command, status: status === 'completed' ? 'completed' : 'failed',
        exitCode: status === 'completed' ? 0 : 143, aggregatedOutput: 'final command output' };
      await f.notify('item/completed', { ...child, item: { ...late, id: 'unseen-command' } });
      await f.notify('item/agentMessage/delta', { ...child, itemId: 'late-text', delta: 'Late text' });
      await f.notify('item/completed', { ...child, item: late });
      await f.notify('item/completed', { ...child, item: late });

      expect(f.nativeEvents.filter(event => event.kind === 'tool-result' && event.toolCallId === command.id))
        .toEqual([expect.objectContaining({ sidechainId: 'child', output: expect.objectContaining({
          aggregatedOutput: 'final command output', status,
        }) })]);
      expect(f.nativeEvents).not.toContainEqual(expect.objectContaining({ kind: 'tool-result', toolCallId: 'unseen-command' }));
      expect(f.nativeEvents).not.toContainEqual(expect.objectContaining({ kind: 'message-delta', sidechainId: 'child', text: 'Late text' }));
      await expect(f.session.controlNativeSubagent?.({ toolId: anchor.toolCallId, command: { kind: 'stop' } }))
        .resolves.toEqual({ status: 'not_running' });
    } finally { await f.runtime.dispose(); }
  });

  it.each([true, false])('binds the Code Mode override to the native thread when the feature is %s', async enabled => {
    const f = fixture({ codexCodeModeEnabled: 'on', sessionsCodeModeEnabled: enabled });
    try {
      await startCodexAppServerRuntime(f.runtime);
      const start = f.requests.find(request => request.method === 'thread/start');
      expect(start).toBeDefined();
      const config = (start!.params as { config?: Record<string, unknown> }).config;
      expect(config?.['features.code_mode.enabled']).toBe(enabled ? true : undefined);
    } finally { await f.runtime.dispose(); }
  });

  it('commits child text while the lifecycle receipt is pending', async () => {
    const observation = Promise.withResolvers<void>();
    const f = fixture(undefined, undefined, observation.promise);
    let notifications: Promise<void> | undefined;
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
      notifications = (async () => {
        await f.notify('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
        await f.notify('item/agentMessage/delta', { threadId: 'child', turnId: 'child-turn', itemId: 'answer', delta: 'Child answer' });
        await f.notify('item/completed', { threadId: 'child', turnId: 'child-turn', item: { id: 'answer', type: 'agentMessage', text: 'Child answer' } });
        await f.notify('turn/completed', { threadId: 'child', turn: { id: 'child-turn', status: 'completed' } });
      })();
      await vi.waitFor(() => expect(f.nativeEvents).toContainEqual(expect.objectContaining({
        kind: 'transcript-message-committed', sidechainId: 'child', text: 'Child answer',
      })));
    } finally {
      observation.resolve();
      await notifications;
      await f.runtime.dispose();
    }
  });

  it('keeps the native nickname in every receipt and only the first transcript anchor', async () => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      const start = (agentNickname: string) => f.notify('thread/started', {
        thread: { id: 'child', parentThreadId: 'parent', agentNickname },
      });
      await start('Scout');
      await start('Replacement');
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'first' } });
      await f.notify('turn/completed', { threadId: 'child', turn: { id: 'first', status: 'completed' } });
      await start('Late');
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'second' } });
      const roots = f.nativeEvents.filter(event => event.kind === 'tool-call' && event.toolName === 'SubAgent');
      expect(roots.map(event => event.kind === 'tool-call' ? event.input : null)).toEqual([
        expect.objectContaining({ nickname: 'Scout' }),
        expect.not.objectContaining({ nickname: expect.anything() }),
      ]);
      expect(f.observations).toMatchObject([
        { status: 'running', nativeChild: { vendorSessionId: 'child', label: 'Scout' } },
        { status: 'completed', nativeChild: { vendorSessionId: 'child', label: 'Scout' } },
        { status: 'running', nativeChild: { vendorSessionId: 'child', label: 'Scout' } },
      ]);
    } finally { await f.runtime.dispose(); }
  });
  it.each([
    { child: false, failureFirst: true },
    { child: false, failureFirst: false },
    { child: true, failureFirst: true },
    { child: true, failureFirst: false },
    { child: false, failureFirst: false, yielded: true },
    { child: true, failureFirst: false, yielded: true },
    { child: false, failureFirst: false, yielded: true, nativeBeforeYield: true },
    { child: true, failureFirst: false, yielded: true, nativeBeforeYield: true },
  ])('retains an independent script failure (child=$child, failureFirst=$failureFirst, yielded=$yielded, nativeBeforeYield=$nativeBeforeYield)', async ({ child, failureFirst, yielded, nativeBeforeYield }) => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Execute two scripts' }, { turnId: 'host-turn' });
      if (child) {
        await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
        await f.notify('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
      }
      const scope = { threadId: child ? 'child' : 'parent', turnId: child ? 'child-turn' : 'parent-turn' };
      const notify = (item: unknown, method = 'rawResponseItem/completed') => f.notify(method, { ...scope, item });
      const failedScript = async () => {
        await notify({ type: 'custom_tool_call', call_id: 'failed-script', name: 'exec', input: 'throw new Error("failed before dispatch")' });
        await notify({ type: 'custom_tool_call_output', call_id: 'failed-script', output: 'Script failed before a native command existed' });
      };
      const nativeScript = async () => {
        await notify({ type: 'custom_tool_call', call_id: 'successful-script', name: 'exec', input: 'await tools.exec_command({cmd:"pwd"});' });
        if (nativeBeforeYield) {
          await notify({ type: 'function_call', call_id: 'native-command', name: 'exec_command', arguments: '{"cmd":"pwd"}' });
        }
        if (yielded) {
          // rust-v0.162.1 execute_handler.rs keeps a yielded cell running;
          // delegate.rs dispatches its native tool independently of the next exec.
          await notify({ type: 'custom_tool_call_output', call_id: 'successful-script', output: [
            { type: 'input_text', text: 'Script running with cell ID 1\nWall time 0.1 seconds\nOutput:\n' },
          ] });
          await notify({ type: 'custom_tool_call', call_id: 'failed-script', name: 'exec', input: 'throw new Error("failed before dispatch")' });
        }
        await notify({ type: 'function_call', call_id: 'native-command', name: 'exec_command', arguments: '{"cmd":"pwd"}' });
        await notify({ type: 'commandExecution', id: 'native-command', command: 'pwd' }, 'item/started');
        await notify({ type: 'function_call_output', call_id: 'native-command', output: '{"exit_code":0,"output":"/workspace"}' });
        await notify({ type: 'commandExecution', id: 'native-command', command: 'pwd', exitCode: 0 }, 'item/completed');
        if (yielded) {
          await notify({ type: 'custom_tool_call_output', call_id: 'failed-script', output: 'Script failed before a native command existed' });
        } else {
          await notify({ type: 'custom_tool_call_output', call_id: 'successful-script', output: 'Script completed' });
        }
      };
      if (yielded) await nativeScript();
      else if (failureFirst) { await failedScript(); await nativeScript(); }
      else { await nativeScript(); await failedScript(); }
      await f.notify('turn/completed', { threadId: scope.threadId, turn: { id: scope.turnId, status: 'completed' } });
      if (!child) await waitForCodexAppServerRuntimeTurnCompletion(f.runtime);
      const tools = f.nativeEvents.filter(event => event.kind === 'tool-call' || event.kind === 'tool-result')
        .filter(event => ['native-command', 'successful-script', 'failed-script'].includes(event.toolCallId));
      // Codex names no Script for a command, so one from a yielded Script lands under the Script that is active then.
      const parent = yielded && !nativeBeforeYield ? 'failed-script' : 'successful-script';
      const command = tools.filter(event => event.toolCallId === 'native-command');
      expect(command).toMatchObject([
        { kind: 'tool-call', toolName: 'Bash' },
        { kind: 'tool-result', output: { exit_code: 0, output: '/workspace' } },
      ]);
      expect(command.map(event => event.sidechainId || undefined)).toEqual([parent, parent]);
      expect(tools.filter(event => event.toolCallId === 'successful-script')).toMatchObject([
        { kind: 'tool-call', toolName: 'Script' },
        { kind: 'tool-result', output: { output: yielded ? expect.any(Array) : 'Script completed' } },
      ]);
      expect(tools.filter(event => event.toolCallId === 'failed-script')).toMatchObject([
        { kind: 'tool-call', toolName: 'Script' },
        { kind: 'tool-result', output: { output: 'Script failed before a native command existed' }, isError: true },
      ]);
    } finally { await f.runtime.dispose(); }
  });
  it.each([{ child: false }, { child: true }])('shows what a running command prints until its result (child=$child)', async ({ child }) => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Build' }, { turnId: 'host-turn' });
      if (child) {
        await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
        await f.notify('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
      }
      const scope = { threadId: child ? 'child' : 'parent', turnId: child ? 'child-turn' : 'parent-turn' };
      const command = { type: 'commandExecution', id: 'build', command: 'build' };
      const print = (delta: string, itemId = 'build') => f.notify('item/commandExecution/outputDelta', { ...scope, itemId, delta });
      await print('before the call is known');
      await f.notify('item/started', { ...scope, item: command });
      await print('step 1\n');
      await print(`${'x'.repeat(9_000)}\n`);
      await print('step 2\n');
      await print('another command', 'unknown');
      await f.notify('item/completed', { ...scope, item: { ...command, status: 'completed', aggregatedOutput: 'all of it', exitCode: 0 } });
      await print('late');
      const events = f.nativeEvents.filter(event => 'toolCallId' in event && event.toolCallId === 'build');
      expect(events.map(event => event.kind)).toEqual(['tool-call', 'tool-progress', 'tool-progress', 'tool-progress', 'tool-result']);
      const progress = events.flatMap(event => event.kind === 'tool-progress' ? [event] : []);
      expect(progress[0]).toMatchObject({ progress: { toolName: 'Bash', content: [{ type: 'text', text: 'step 1\n' }] },
        ...(child ? { sidechainId: 'child' } : { turnId: 'host-turn' }) });
      const last = progress[2]!.progress as { content: Array<{ text: string }> };
      expect(last.content[0]!.text).toMatch(/^…x+\nstep 2\n$/);
      expect(last.content[0]!.text.length).toBeLessThan(9_000);
    } finally { await f.runtime.dispose(); }
  });
  it('retains raw-only child tools without orphan results or typed/raw duplicates', async () => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
      const notify = (item: unknown, method = 'rawResponseItem/completed') => f.notify(method, {
        threadId: 'child', turnId: 'child-turn', item,
      });
      await notify({ type: 'function_call_output', call_id: 'hidden', output: 'private internal result' });
      await notify({ type: 'custom_tool_call', call_id: 'code-wrapper', name: 'exec', input: 'await tools.exec_command({cmd:"pwd"});' });
      await notify({ type: 'function_call', call_id: 'call-pwd', name: 'exec_command', arguments: '{"cmd":"pwd"}' });
      await notify({ type: 'function_call_output', call_id: 'call-pwd', output: '{"exit_code":101,"output":"bubblewrap is unavailable"}' });
      await notify({ type: 'commandExecution', id: 'call-pwd', command: 'pwd' }, 'item/started');
      await notify({ type: 'commandExecution', id: 'call-pwd', command: 'pwd', exitCode: 101 }, 'item/completed');
      await notify({ type: 'custom_tool_call_output', call_id: 'code-wrapper', output: 'Script completed' });
      await f.notify('turn/completed', { threadId: 'child', turn: { id: 'child-turn', status: 'completed' } });
      const tools = f.nativeEvents.filter((event) => (event.kind === 'tool-call' || event.kind === 'tool-result')
        && (event.sidechainId === 'child' || event.sidechainId === 'code-wrapper'));
      expect(tools).toEqual([
        expect.objectContaining({ kind: 'tool-call', toolCallId: 'code-wrapper', toolName: 'Script', sidechainId: 'child' }),
        expect.objectContaining({ kind: 'tool-call', toolCallId: 'call-pwd', toolName: 'Bash', sidechainId: 'code-wrapper', input: expect.objectContaining({ cmd: 'pwd' }) }),
        expect.objectContaining({ kind: 'tool-result', toolCallId: 'call-pwd', sidechainId: 'code-wrapper', output: { exit_code: 101, output: 'bubblewrap is unavailable' } }),
        expect.objectContaining({ kind: 'tool-result', toolCallId: 'code-wrapper', sidechainId: 'child', output: { output: 'Script completed' } }),
      ]);
      expect(tools.every((event) => !('turnId' in event))).toBe(true);
    } finally { await f.runtime.dispose(); }
  });
  it.each([
    { channel: 'assistant', nativeRetry: false },
    { channel: 'reasoning', nativeRetry: false },
    { channel: 'assistant', nativeRetry: true },
  ] as const)('settles a child $channel draft and retains the next message (nativeRetry=$nativeRetry)', async ({ channel, nativeRetry }) => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent' } });
      await f.notify('error', { threadId: 'child', turnId: 'unobserved-turn', willRetry: true, error: { message: 'diagnostic' } });
      expect(f.observations).toEqual([]);
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
      await f.notify('item/completed', { threadId: 'child', turnId: 'child-turn', item: { id: 'no-output', type: 'agentMessage', text: '' } });
      await f.notify(channel === 'assistant' ? 'item/agentMessage/delta' : 'item/reasoning/textDelta', {
        threadId: 'child', turnId: 'child-turn', itemId: 'removed', delta: 'Removed child draft',
      });
      if (nativeRetry) {
        await f.notify('error', { threadId: 'child', turnId: 'child-turn', willRetry: true, error: { message: 'stream failed' } });
      } else {
        await f.notify('item/completed', { threadId: 'child', turnId: 'child-turn',
          item: { id: 'removed', type: channel === 'assistant' ? 'agentMessage' : 'reasoning', text: '' },
        });
      }
      await f.notify('item/agentMessage/delta', { threadId: 'child', turnId: 'child-turn', itemId: 'retained', delta: 'Retained child answer' });
      await f.notify('item/completed', { threadId: 'child', turnId: 'child-turn', item: { id: 'retained', type: 'agentMessage', text: 'Retained child answer' } });
      await f.notify('turn/completed', { threadId: 'child', turn: { id: 'child-turn', status: 'completed' } });
      const childOutput = f.nativeEvents.filter((event) => 'sidechainId' in event && event.sidechainId === 'child');
      const draft = childOutput.find((event) => event.kind === 'message-delta' && event.text === 'Removed child draft');
      if (draft?.kind !== 'message-delta' || !draft.messageId) throw new Error('Missing child draft identity');
      expect(childOutput.filter((event) => event.kind === 'transcript-message-committed')).toMatchObject([
        { role: channel, messageId: draft.messageId, text: '' },
        { role: 'assistant', text: 'Retained child answer' },
      ]);
      expect(childOutput.filter((event) => event.kind === 'message-delta').map((event) => event.text)).toEqual([
        'Removed child draft', 'Retained child answer',
      ]);
      expect(childOutput.every((event) => !('turnId' in event))).toBe(true);
    } finally { await f.runtime.dispose(); }
  });

  it('admits another native turn on the same retained child without replaying terminal progress', async () => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      await f.notify('item/completed', { threadId: 'parent', turnId: 'parent-turn', item: {
        id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', senderThreadId: 'parent', receiverThreadIds: ['child'], agentsStates: {}, status: 'completed',
      } });
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'first' } });
      await f.notify('turn/completed', { threadId: 'child', turn: { id: 'first', status: 'completed' } });
      await f.notify('item/agentMessage/delta', { threadId: 'child', turnId: 'first', itemId: 'stale', delta: 'Stale' });
      expect(f.events.filter((event) => event.kind === 'turn-complete')).toHaveLength(0);
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'resumed' } });
      await f.notify('item/completed', { threadId: 'child', turnId: 'resumed', item: { id: 'result', type: 'agentMessage', text: 'New result' } });
      await f.notify('turn/completed', { threadId: 'child', turn: { id: 'resumed', status: 'completed' } });
      expect(f.observations.map((input) => input.status)).toEqual(['running', 'completed', 'running', 'completed']);
      expect(f.observations[0]?.observationId).not.toEqual(f.observations[2]?.observationId);
      expect(f.events.some((event) => event.kind === 'message-delta' && JSON.stringify(event.delta).includes('Stale'))).toBe(false);
      expect(f.events.filter((event) => event.kind === 'turn-start')).toHaveLength(1);
      const roots = f.nativeEvents.filter((event) => event.kind === 'tool-call' && event.toolName === 'SubAgent');
      expect(roots).toHaveLength(2);
      expect(roots).toEqual(expect.arrayContaining([
        expect.objectContaining({ toolCallId: JSON.stringify(['child', 'first']), input: expect.objectContaining({ sidechainId: 'child' }) }),
        expect.objectContaining({ toolCallId: JSON.stringify(['child', 'resumed']), input: expect.objectContaining({ sidechainId: 'child' }) }),
      ]));
    } finally { await f.runtime.dispose(); }
  });

  it.each(['completed', 'failed', 'interrupted'] as const)('keeps late child %s output and lifecycle separate from the primary', async (status) => {
    const f = fixture();
    try {
      await startCodexAppServerRuntime(f.runtime);
      await f.runtime.send({ text: 'Delegate' }, { turnId: 'host-turn' });
      await f.notify('thread/started', { thread: { id: 'unrelated', parentThreadId: 'other-parent' } });
      await f.notify('turn/started', { threadId: 'unrelated', turn: { id: 'foreign-turn' } });
      await f.notify('thread/started', { thread: { id: 'child', parentThreadId: 'parent', source: { subAgent: { thread_spawn: { parent_thread_id: 'parent', depth: 1 } } } } });
      await f.notify('turn/started', { threadId: 'child' });
      await f.notify('item/agentMessage/delta', { threadId: 'child', itemId: 'idless', delta: 'Uncorrelated' });
      expect(f.observations).toHaveLength(0);
      await f.notify('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
      await f.notify('item/agentMessage/delta', { threadId: 'child', turnId: 'child-turn', itemId: 'message', delta: 'Child ' });
      await f.notify('item/started', { threadId: 'child', turnId: 'child-turn', item: { id: 'cmd', type: 'commandExecution', command: 'pwd', cwd: '/child' } });
      expect(f.observations).toEqual([expect.objectContaining({ status: 'running', nativeChild: { vendorSessionId: 'child', sidechainId: 'child' } })]);
      expect(f.events.filter((event) => event.kind === 'turn-complete')).toHaveLength(0);
      await f.notify('turn/completed', { threadId: 'parent', turn: { id: 'parent-turn', status: 'completed' } });
      await waitForCodexAppServerRuntimeTurnCompletion(f.runtime);
      await f.notify('item/agentMessage/delta', { threadId: 'child', turnId: 'child-turn', itemId: 'late-message', delta: 'Late child ' });
      await f.notify('item/completed', { threadId: 'child', turnId: 'child-turn', item: { id: 'late-message', type: 'agentMessage', text: 'Late child final' } });
      await f.notify('item/completed', { threadId: 'child', turnId: 'child-turn', item: { id: 'cmd', type: 'commandExecution', stdout: '/child', exitCode: 0 } });
      await f.notify('item/completed', { threadId: 'child', turnId: 'child-turn', item: { id: 'message', type: 'agentMessage', text: 'Child final' } });
      const terminal = { threadId: 'child', turn: { id: 'child-turn', status, error: status === 'failed' ? { message: 'Child failed', additionalDetails: 'failure detail' } : null } };
      await f.notify('turn/completed', terminal);
      await f.notify('turn/completed', terminal);
      expect(f.observations).toHaveLength(2);
      expect(f.observations.at(-1)).toEqual(expect.objectContaining({ status: status === 'interrupted' ? 'aborted' : status,
        ...(status === 'failed' ? { detail: expect.objectContaining({ error: expect.any(String) }) } : {}),
      }));
      expect(f.events).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'tool-call', toolCallId: 'cmd', sidechainId: 'child' }),
        expect.objectContaining({ kind: 'tool-result', toolCallId: 'cmd', sidechainId: 'child' }),
        expect.objectContaining({ kind: 'transcript-agent-message-committed', sidechainId: 'child', body: { type: 'message', message: 'Child final' } }),
      ]));
      expect(f.nativeEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'message-delta', sidechainId: 'child', text: 'Child ' }),
        expect.objectContaining({ kind: 'tool-call', sidechainId: 'child', toolCallId: 'cmd' }),
        expect.objectContaining({ kind: 'tool-result', sidechainId: 'child', toolCallId: 'cmd' }),
        expect.objectContaining({ kind: 'transcript-message-committed', sidechainId: 'child', text: 'Child final' }),
      ]));
      const childDeltas = f.nativeEvents.filter((event) => event.kind === 'message-delta').filter((event) => event.sidechainId === 'child');
      const childMessages = f.nativeEvents.filter((event) => event.kind === 'transcript-message-committed').filter((event) => event.sidechainId === 'child');
      expect(new Set(childDeltas.map((event) => event.messageId)).size).toBe(2);
      expect(childMessages).toHaveLength(2);
      for (const committed of childMessages) {
        const deltas = childDeltas.filter((event) => event.messageId === committed.messageId);
        expect(deltas.length).toBeGreaterThan(0);
        expect(deltas.map((event) => event.text).join('')).toBe(committed.text);
      }
      expect(f.events.filter((event) => event.kind === 'turn-start')).toHaveLength(1);
      expect(f.events.filter((event) => event.kind === 'turn-complete')).toHaveLength(1);
      const roots = f.nativeEvents.filter((event) => event.kind === 'tool-call' && event.toolName === 'SubAgent');
      expect(roots).toEqual([expect.objectContaining({
        toolCallId: JSON.stringify(['child', 'child-turn']),
        input: {
          sidechainId: 'child',
          threadId: 'child',
          providerTurnId: 'child-turn',
          parentThreadId: 'parent',
          nativeChildControl: { stop: true },
        },
      })]);
      expect(roots[0]).not.toHaveProperty('sidechainId');
      expect(roots[0]).not.toHaveProperty('turnId');
      const results = f.nativeEvents.filter((event) => event.kind === 'tool-result' && event.toolCallId === JSON.stringify(['child', 'child-turn']));
      expect(results).toEqual([expect.objectContaining({
        output: expect.objectContaining({ sidechainId: 'child', threadId: 'child', providerTurnId: 'child-turn', status }),
        ...(status === 'failed' ? { isError: true } : {}),
      })]);
      expect(results[0]).not.toHaveProperty('sidechainId');
      expect(results[0]).not.toHaveProperty('turnId');
      for (const event of [...f.events, ...f.nativeEvents].filter((event) => 'sidechainId' in event && event.sidechainId === 'child')) {
        expect(event).not.toHaveProperty('turnId');
      }
      if (status !== 'failed') expect(results[0]).not.toHaveProperty('isError');
    } finally { await f.runtime.dispose(); }
  });
});
