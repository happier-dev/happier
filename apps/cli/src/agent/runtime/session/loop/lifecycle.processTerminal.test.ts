import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { createSessionOwnerMetadataV1, SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { cleanupBackendRunResources } from '@/agent/runtime/cleanupBackendRunResources';
import { registerRunnerTerminationHandlers, type RunnerTerminationHandlerRegistration } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import type { RunnerTerminationEvent } from '@/agent/runtime/lifecycle/runnerTerminationOutcome';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import type { Metadata } from '@/api/types';
import { logger } from '@/ui/logger';

import { runSessionLoopLifecycle } from './lifecycle';
import { createLifecycleParams, createMetadata } from './lifecycle.testkit';

afterEach(() => vi.restoreAllMocks());

it.each([true, false])('keeps the original lifecycle failure when the prompt failed: %s', async promptFailed => {
  const promptFailure = new Error('Prompt failed');
  const disposalFailure = new Error('Native runtime disposal failed');
  const params = createLifecycleParams({
    runPermissionModePromptLoopFn: async () => { if (promptFailed) throw promptFailure; },
  });
  const dispose = vi.fn();
  const warning = vi.spyOn(logger, 'warn');
  vi.mocked(params.runtime.resetOrDisposeRuntime).mockRejectedValue(disposalFailure);

  await expect(runSessionLoopLifecycle({
    ...params,
    config: { ...params.config, onDispose: dispose },
    deps: { ...params.deps, cleanupBackendRunResourcesFn: cleanupBackendRunResources },
  })).rejects.toBe(promptFailed ? promptFailure : disposalFailure);

  expect(dispose).toHaveBeenCalledOnce();
  if (promptFailed) expect(warning).toHaveBeenCalledWith(
    expect.stringContaining('Session teardown failed'), expect.objectContaining({ errorClass: 'Error' }),
  );
});

it('finishes the Home turn and stops the runner while the daemon start marker is pending', async () => {
  const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
  const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
  let releaseStart!: () => void;
  const startPending = new Promise<void>(resolve => { releaseStart = resolve; });
  const markerEvents: string[] = [];
  const stopped = { kind: 'signal', signal: 'SIGTERM', stoppedByPerson: true } as const;
  let termination: RunnerTerminationHandlerRegistration | undefined;
  const run = runSessionLoopLifecycle({
    ...base, opts: { ...base.opts, startedBy: 'daemon' },
    config: { ...base.config, startRuntimeBeforeFirstPrompt: true,
      lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
    deps: { ...base.deps,
      notifyDaemonConnectedServiceTurnLifecycleFn: async ({ event, turnId }) => {
        markerEvents.push(event);
        if (event === 'task_started') await startPending;
        return { status: 'continue', turnCustody: { status: 'recorded', activeTurnId: turnId ?? null } };
      },
      registerRunnerTerminationHandlersFn: options => {
        termination = registerRunnerTerminationHandlers({ ...options, process: new EventEmitter(), exit() {}, sessionExitReport: null });
        return termination;
      },
    },
  });
  try {
    const subscription = vi.mocked(base.runtime.subscribeRuntimeEvents!);
    await vi.waitFor(() => expect(subscription).toHaveBeenCalled());
    const [emit] = subscription.mock.calls[0]!;
    const facts = { sessionId: base.session.sessionId, emittedAtMs: Date.now(), turnId: 'pending-marker' };
    emit(AgentSessionRuntimeEventV1Schema.parse({ ...facts, sequence: 1, kind: 'turn-start', startedBy: 'provider' }));
    await vi.waitFor(() => expect(markerEvents).toEqual(['task_started']));
    emit(AgentSessionRuntimeEventV1Schema.parse({ ...facts, sequence: 2, kind: 'turn-complete' }));
    termination!.requestTermination(stopped);
    await vi.waitFor(() => {
      const actions = vi.mocked(base.session.enqueueSessionTurnMutation!).mock.calls.map(([mutation]) => mutation.action);
      expect(actions).toEqual(['begin', 'complete']);
      expect(base.session.endSessionAndClose).toHaveBeenCalledOnce();
    });
    expect(markerEvents.filter(event => event !== 'foreground_stop_requested')).toEqual(['task_started']);
    releaseStart();
    await vi.waitFor(() => expect(markerEvents).toContain('assistant_message_end'));
  } finally {
    releaseStart();
    termination?.requestTermination(stopped);
    await run;
    restoreHttp();
  }
});

it.each(['immediate', 'host fallback', 'observer outcome'] as const)('settles a retried Stop through %s', async settlement => {
  const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
  const base = createLifecycleParams({ runPermissionModePromptLoopFn: runPermissionModePromptLoop });
  const sessionId = base.session.sessionId;
  const turnId = 'held-turn';
  const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
  const session = Object.assign(base.session, { rpcHandlerManager: rpc });
  let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
  let sequence = 0;
  const emit = (event: Readonly<Record<string, unknown>>) => {
    if (!listener) throw new Error('Native runtime has no subscriber');
    listener(AgentSessionRuntimeEventV1Schema.parse({
      sessionId, sequence: ++sequence, emittedAtMs: Date.now(), ...event,
    }));
  };
  const provider: AgentSessionRuntime = {
    async send(request) {
      emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
      emit({ kind: 'turn-start', turnId, startedBy: 'host' });
      return { status: 'admitted' };
    },
    watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
    dispose() {},
  };
  let rejectInterrupt = true;
  const runtime = createNativeAgentSessionOperations(provider, sessionId, undefined, undefined, undefined, undefined, undefined, {
    context: { signal: new AbortController().signal } as AgentSessionRuntimeContext, cwd: '/tmp/project', connectedAccounts: [],
    capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
    cancellation: { declared: true, cancel: async request => {
      expect(request.turnId).toBe(turnId);
      if (rejectInterrupt) return { status: 'unavailable', diagnostic: {
        severity: 'error', code: 'cursor_cloud_target_unavailable', message: 'The Cloud Agent could not be found.',
        details: { httpStatus: 404 },
      } };
      if (settlement === 'immediate') emit({ kind: 'turn-cancelled', turnId, cause: 'user' });
      return {
        status: 'requested', turnId,
        ...(settlement === 'observer outcome' ? { outcomeReportedByRuntime: true as const }
          : settlement === 'host fallback' ? { providerStopAccepted: true as const } : {}),
      };
    } },
    configuration: { declared: false }, compaction: { capability: null },
  });
  let termination: RunnerTerminationHandlerRegistration | undefined;
  const metadata = settlement !== 'immediate' ? { ...base.runtimeMetadata,
    runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { source: 'cloud' } },
  } satisfies Metadata : base.runtimeMetadata;
  const run = runSessionLoopLifecycle({ ...base, session, runtime, hookRuntime: runtime, runtimeMetadata: metadata,
    config: { ...base.config, startRuntimeBeforeFirstPrompt: true,
      lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
    deps: { ...base.deps, registerRunnerTerminationHandlersFn: options => {
      termination = registerRunnerTerminationHandlers({ ...options, processLifecycleOwnership: 'caller', sessionExitReport: null, exit() {} });
      return termination;
    } },
  });
  const abort = () => rpc.handleRequest({ method: `${sessionId}:abort`, params: {} });
  const mutations = () => vi.mocked(session.enqueueSessionTurnMutation!).mock.calls.map(([mutation]) => mutation);
  const cancellations = () => mutations().filter(mutation => mutation.action === 'cancel');
  try {
    await vi.waitFor(() => expect(listener).toBeTypeOf('function'));
    await runtime.sendTurnPrompt('Hold this turn', { localId: 'original-input', turnId, userMessageSeq: 1 });
    await vi.waitFor(() => expect(mutations()).toContainEqual(expect.objectContaining({ action: 'begin', turnId })));
    expect(runtime.canStartNewTurn?.()).toBe(false);

    expect(await abort()).toMatchObject({
      errorCode: 'cursor_cloud_target_unavailable', error: 'The Cloud Agent could not be found.',
      failureCause: { phase: 'session.turn.cancel', errorCode: 'cursor_cloud_target_unavailable', httpStatus: 404 },
    });
    expect(runtime.canStartNewTurn?.()).toBe(false);
    expect(cancellations()).toEqual([]);

    rejectInterrupt = false;
    expect(await abort()).toBeUndefined();
    if (settlement === 'observer outcome') {
      expect(session.settleExplicitStopTurn).not.toHaveBeenCalled();
      expect(cancellations()).toEqual([]);
      emit({ kind: 'turn-failed', turnId, diagnostic: {
        severity: 'error', code: 'outcome_unknown', message: 'Check the turn in Codex.',
      } });
      await vi.waitFor(() => expect(mutations()).toContainEqual(expect.objectContaining({ action: 'fail', turnId })));
      expect(cancellations()).toEqual([]);
    } else {
      expect(session.settleExplicitStopTurn).toHaveBeenCalledWith(turnId, expect.any(Number));
      if (settlement === 'host fallback') expect(cancellations()).toEqual([]);
      else await vi.waitFor(() => expect(cancellations()).toEqual([expect.objectContaining({ turnId })]));
    }
    if (settlement !== 'host fallback') expect(runtime.canStartNewTurn?.()).toBe(true);
  } finally {
    termination?.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
    await run;
    restoreHttp();
  }
});

describe('host process-terminal metadata publication', () => {
  it('shows streamed and commit-only answers in Logs only without repeating the streamed answer', async () => {
    const base = createLifecycleParams();
    const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
    let sequence = 0;
    const emit = (event: Readonly<Record<string, unknown>>) => {
      const listener = vi.mocked(base.runtime.subscribeRuntimeEvents!).mock.calls[0]?.[0];
      if (!listener) throw new Error('Runtime event subscription was unavailable');
      listener(AgentSessionRuntimeEventV1Schema.parse({ sessionId: base.session.sessionId, emittedAtMs: 1,
        sequence: ++sequence, ...(event.kind === 'turn-start' ? { startedBy: 'provider' } : {}), ...event }));
    };
    const terminalAnswers = () => base.messageBuffer.getMessages().filter(message => message.type === 'assistant')
      .map(message => message.content);
    const ttyDescriptors = [process.stdin, process.stdout].map(stream => Object.getOwnPropertyDescriptor(stream, 'isTTY'));
    for (const stream of [process.stdin, process.stdout]) {
      Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
    }
    const renderFn = vi.fn(() => ({
      rerender: vi.fn(),
      unmount: vi.fn(),
      waitUntilExit: async () => undefined,
      waitUntilRenderFlush: async () => undefined,
      cleanup: vi.fn(),
      clear: vi.fn(),
    }));
    try {
      await runSessionLoopLifecycle({ ...base,
        config: { ...base.config, shouldRenderTerminalDisplay: () => true },
        opts: { ...base.opts, startedBy: 'terminal' },
        deps: { ...base.deps, remoteOnlyTerminalDisplayComponent: () => null,
          renderFn,
          runPermissionModePromptLoopFn: async () => {
            expect(renderFn).toHaveBeenCalledOnce();
            emit({ kind: 'turn-start', turnId: 'first' });
            emit({ kind: 'message-delta', turnId: 'first', channel: 'reasoning', text: 'Internal reasoning.' });
            emit({ kind: 'message-delta', turnId: 'first', channel: 'assistant', text: 'First' });
            emit({ kind: 'message-delta', turnId: 'first', channel: 'assistant', text: ' ' });
            emit({ kind: 'message-delta', turnId: 'first', channel: 'assistant', text: 'answer.' });
            expect(terminalAnswers()).toEqual(['First answer.']);
            emit({ kind: 'transcript-message-committed', turnId: 'first', role: 'assistant', messageId: 'first-answer', text: 'First answer.' });
            emit({ kind: 'turn-complete', turnId: 'first' });
            emit({ kind: 'turn-start', turnId: 'second' });
            emit({ kind: 'message-delta', turnId: 'second', channel: 'assistant', messageId: 'retry-answer', text: 'Failed attempt.' });
            emit({ kind: 'transcript-message-committed', turnId: 'second', role: 'assistant', messageId: 'retry-answer', text: 'Failed attempt.' });
            expect(terminalAnswers()).toEqual(['First answer.', 'Failed attempt.']);
            emit({ kind: 'transcript-message-retracted', turnId: 'second', messageIds: ['retry-answer'] });
            expect(terminalAnswers()).toEqual(['First answer.']);
            emit({ kind: 'transcript-message-committed', turnId: 'second', role: 'assistant', messageId: 'second-answer', text: 'Second answer.' });
            emit({ kind: 'turn-complete', turnId: 'second' });
          },
        },
      });
      expect(terminalAnswers()).toEqual(['First answer.', 'Second answer.']);
    } finally {
      restoreHttp();
      for (const [index, stream] of [process.stdin, process.stdout].entries()) {
        const descriptor = ttyDescriptors[index];
        if (descriptor) Object.defineProperty(stream, 'isTTY', descriptor);
        else Reflect.deleteProperty(stream, 'isTTY');
      }
    }
  });

  it.each<{ event: RunnerTerminationEvent; stopped: boolean; runtimeEndCause?: 'processExited' | 'providerEnded' | 'connectionLost'; terminalExitCode?: number }>([
    { event: { kind: 'killSession' }, stopped: true },
    { event: { kind: 'exit', code: 0 }, stopped: true },
    { event: { kind: 'signal', signal: 'SIGTERM' }, stopped: true },
    // The host's own Stop names why; the runner's single exit write carries it.
    { event: { kind: 'signal', signal: 'SIGTERM', lifecycleStateReason: 'machine_access_withdrawn' }, stopped: true },
    { event: { kind: 'uncaughtException', error: new Error('native crash') }, stopped: false },
    { event: { kind: 'exit', code: 1 }, stopped: false },
    { event: { kind: 'exit', code: 0 }, stopped: false, runtimeEndCause: 'processExited' },
    // Codex's unexpected native exit currently arrives as providerEnded too.
    { event: { kind: 'exit', code: 0 }, stopped: false, runtimeEndCause: 'providerEnded' },
    { event: { kind: 'exit', code: 0 }, stopped: false, runtimeEndCause: 'connectionLost' },
    { event: { kind: 'exit', code: 0 }, stopped: true, terminalExitCode: 0 },
    { event: { kind: 'exit', code: 7 }, stopped: false, terminalExitCode: 7 },
  ])(
    'publishes stopped=$stopped for $event.kind/$runtimeEndCause/$terminalExitCode only after native disposal', async ({ event, stopped, runtimeEndCause, terminalExitCode }) => {
      const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
      const base = createLifecycleParams();
      const fixture = createMutableApiSessionClientFixture<Metadata>({ sessionId: 'session-1',
        metadata: { ...createMetadata(), lifecycleState: 'running', lifecycleStateSince: 1 } });
      let disposed = false;
      let exitWrites = 0;
      const ended: { metadata: Metadata | null } = { metadata: null };
      let runtimeEvent: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      // The Session fixture replaces Home transport/persistence. Native runtime,
      // prompt loop, termination handler and resource disposal remain real.
      const session = Object.assign(fixture, {
        hasOwnerMetadataAuthority: () => true,
        updateMetadataAsCurrentPublisher: async (update: Parameters<typeof fixture.updateMetadataAsCurrentPublisher>[0]) => {
          expect(disposed).toBe(true);
          exitWrites += 1;
          fixture.updateMetadata(current => {
            const next = update(current!);
            const projected = createSessionOwnerMetadataV1({ metadata: next });
            expect(projected.ok).toBe(true);
            if (projected.ok) expect(SessionOwnerMetadataV1Schema.parse(projected.ownerMetadata).runtime?.lifecycleState).toBe('stopped');
            return next;
          });
        },
        enqueueSessionEventCommitted: base.session.enqueueSessionEventCommitted,
        enqueueSessionTurnMutation: base.session.enqueueSessionTurnMutation,
        endSessionAndClose: async () => { ended.metadata = fixture.getMetadataSnapshot(); await fixture.close(); },
      });
      const provider: AgentSessionRuntime = {
        async send() { throw new Error('No input is queued'); },
        watch(listener) { runtimeEvent = listener; return { dispose() {} }; },
        dispose() { disposed = true; },
      };
      const runtime = createNativeAgentSessionOperations(provider, 'session-1', undefined, undefined, undefined, undefined, undefined, {
        context: {} as AgentSessionRuntimeContext, cwd: '/tmp/project', connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
      });
      const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
        mode => mode.permissionMode, { batcher: combinePermissionModeQueuedPrompts });
      let termination: RunnerTerminationHandlerRegistration | undefined;
      const startedAt = Date.now();
      const run = runSessionLoopLifecycle({ ...base, session, runtime, hookRuntime: runtime,
        ...(terminalExitCode !== undefined ? { terminalRemoteModeLoop: {
          startingMode: 'terminal' as const, remoteExitCode: 0, topology: 'shared' as const, remoteWritable: true,
          runTerminal: async () => ({ type: 'exit' as const, code: terminalExitCode }),
          runRemote: async () => 'exit' as const, onModeChange() {},
        } } : {}),
        permissionModeState: { ...base.permissionModeState, messageQueue: queue },
        config: { ...base.config, lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
        deps: {
          runPermissionModePromptLoopFn: runPermissionModePromptLoop,
          cleanupBackendRunResourcesFn: cleanupBackendRunResources,
          registerRunnerTerminationHandlersFn: params => {
            termination = registerRunnerTerminationHandlers({ ...params, process: new EventEmitter(), exit() {} });
            return termination;
          },
        },
      });
      let runSettled = false;
      try {
        await vi.waitFor(() => expect(termination).toBeDefined());
        if (terminalExitCode === undefined) {
          if (runtimeEndCause) {
            runtimeEvent!(AgentSessionRuntimeEventV1Schema.parse({ kind: 'runtime-ended', cause: runtimeEndCause,
              retryable: false, sessionId: 'session-1', sequence: 1, emittedAtMs: Date.now() }));
          } else termination!.requestTermination(event);
          await termination!.whenTerminated;
        }
        const commandExitCode = await run;
        runSettled = true;
        expect(commandExitCode).toBe(terminalExitCode);
        expect(disposed).toBe(true);
        expect(ended.metadata?.lifecycleState).toBe(stopped ? 'stopped' : 'running');
        if (stopped) expect(ended.metadata?.lifecycleStateSince).toBeGreaterThanOrEqual(startedAt);
        else expect(ended.metadata?.lifecycleStateSince).toBe(1);
        expect(ended.metadata?.lifecycleStateReason).toBe(event.kind === 'signal' ? event.lifecycleStateReason : undefined);
        expect(exitWrites).toBe(stopped ? 1 : 0);
      } finally {
        if (!runSettled) termination?.requestTermination({ kind: 'killSession' });
        await run;
        restoreHttp();
      }
    });
});

it('sends a protected runner\'s clean exit to its daemon, which holds the owner key', async () => {
  const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
  const base = createLifecycleParams();
  const fixture = createMutableApiSessionClientFixture<Metadata>({ sessionId: 'session-1',
    metadata: { ...createMetadata(), lifecycleState: 'running', lifecycleStateSince: 1 } });
  const published: unknown[] = [];
  // A reopened encrypted Session's runner holds only the Session key: its owner-field write is refused.
  const session = Object.assign(fixture, {
    canWriteOwnerMetadata: () => false,
    updateMetadataAsCurrentPublisher: async () => { throw new Error('Session-key writer cannot set lifecycleState'); },
    enqueueSessionEventCommitted: base.session.enqueueSessionEventCommitted,
    enqueueSessionTurnMutation: base.session.enqueueSessionTurnMutation,
    endSessionAndClose: async () => { await fixture.close(); },
  });
  const provider: AgentSessionRuntime = {
    async send() { throw new Error('No input is queued'); },
    watch() { return { dispose() {} }; },
    dispose() {},
  };
  const runtime = createNativeAgentSessionOperations(provider, 'session-1', undefined, undefined, undefined, undefined, undefined, {
    context: {} as AgentSessionRuntimeContext, cwd: '/tmp/project', connectedAccounts: [],
    capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
    cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
  });
  const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
    mode => mode.permissionMode, { batcher: combinePermissionModeQueuedPrompts });
  let termination: RunnerTerminationHandlerRegistration | undefined;
  const startedAt = Date.now();
  const run = runSessionLoopLifecycle({ ...base, session, runtime, hookRuntime: runtime,
    publishOwnerRuntimeFacts: async facts => { published.push(facts); },
    permissionModeState: { ...base.permissionModeState, messageQueue: queue },
    config: { ...base.config, lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
    deps: {
      runPermissionModePromptLoopFn: runPermissionModePromptLoop,
      cleanupBackendRunResourcesFn: cleanupBackendRunResources,
      registerRunnerTerminationHandlersFn: params => {
        termination = registerRunnerTerminationHandlers({ ...params, process: new EventEmitter(), exit() {} });
        return termination;
      },
    },
  });
  try {
    await vi.waitFor(() => expect(termination).toBeDefined());
    termination!.requestTermination({ kind: 'signal', signal: 'SIGTERM', lifecycleStateReason: 'machine_access_withdrawn' });
    await termination!.whenTerminated;
    await run;
    expect(published).toEqual([{ lifecycleExit: { stoppedAt: expect.any(Number), reason: 'machine_access_withdrawn' } }]);
    expect((published[0] as { lifecycleExit: { stoppedAt: number } }).lifecycleExit.stoppedAt).toBeGreaterThanOrEqual(startedAt);
  } finally {
    restoreHttp();
  }
});

it.each(['session host', 'own process'] as const)('tells a guest why their Session ended on another person\'s computer, and forgets it at the next start (%s)', async runner => {
  const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
  const base = createLifecycleParams();
  const fixture = createMutableApiSessionClientFixture<Metadata>({ sessionId: 'session-1',
    metadata: { ...createMetadata(), lifecycleStateReason: 'machine_access_withdrawn' } });
  let ended: Metadata | null = null;
  let stopReason: 'machine_access_withdrawn' | null = null;
  const ownProcess = new EventEmitter();
  // This runner holds the Session key only, and its daemon has no sign-in of the guest either.
  const session = Object.assign(fixture, {
    canWriteOwnerMetadata: () => false,
    hasOwnerMetadataAuthority: () => false,
    getStopReason: () => stopReason,
    updateMetadataAsCurrentPublisher: async () => { throw new Error('Session-key writer cannot set lifecycleState'); },
    enqueueSessionEventCommitted: base.session.enqueueSessionEventCommitted,
    enqueueSessionTurnMutation: base.session.enqueueSessionTurnMutation,
    endSessionAndClose: async () => { ended = fixture.getMetadataSnapshot(); await fixture.close(); },
  });
  const provider: AgentSessionRuntime = {
    async send() { throw new Error('No input is queued'); },
    watch() { return { dispose() {} }; },
    dispose() {},
  };
  const runtime = createNativeAgentSessionOperations(provider, 'session-1', undefined, undefined, undefined, undefined, undefined, {
    context: {} as AgentSessionRuntimeContext, cwd: '/tmp/project', connectedAccounts: [],
    capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
    cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
  });
  const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
    mode => mode.permissionMode, { batcher: combinePermissionModeQueuedPrompts });
  let termination: RunnerTerminationHandlerRegistration | undefined;
  const run = runSessionLoopLifecycle({ ...base, session, runtime, hookRuntime: runtime,
    permissionModeState: { ...base.permissionModeState, messageQueue: queue },
    config: { ...base.config, lifecycleHooks: { createCheckpointLifecycle: () => ({}) } },
    deps: {
      runPermissionModePromptLoopFn: runPermissionModePromptLoop,
      cleanupBackendRunResourcesFn: cleanupBackendRunResources,
      registerRunnerTerminationHandlersFn: params => {
        termination = registerRunnerTerminationHandlers({ ...params, process: ownProcess, exit() {} });
        return termination;
      },
    },
  });
  try {
    await vi.waitFor(() => expect(termination).toBeDefined());
    await vi.waitFor(() => expect(fixture.getMetadataSnapshot()).not.toHaveProperty('lifecycleStateReason'));
    if (runner === 'session host') {
      termination!.requestTermination({ kind: 'signal', signal: 'SIGTERM', lifecycleStateReason: 'machine_access_withdrawn' });
    } else {
      // Its daemon says why, and signals at once: the signal itself carries nothing.
      stopReason = 'machine_access_withdrawn';
      ownProcess.emit('SIGTERM');
    }
    await termination!.whenTerminated;
    await run;
    expect(ended).toMatchObject({ lifecycleStateReason: 'machine_access_withdrawn' });
  } finally {
    restoreHttp();
  }
});
