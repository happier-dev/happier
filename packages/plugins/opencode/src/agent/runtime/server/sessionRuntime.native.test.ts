import { describe, expect, it, vi } from 'vitest';
import {
  AgentSessionRuntimeEventSchema,
  type AgentSessionInputFilesService,
  type AgentSessionProviderBinding,
  type AgentSessionSendRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1 } from '@happier-dev/protocol/runtime';
import { MODEL_IMAGE_INPUT_UNSUPPORTED_CODE } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';

import { readOpenCodePermissionIntentChangeRefusal } from '../../permissions/policy.js';
import { createOpenCodeExecutionRunConversation } from './executionRunRuntime.js';
import type { OpenCodeRuntimeTurnOperations } from './operations.js';
import type { OpenCodeRuntimeEvent } from './runtimeEvents.js';
import { createOpenCodeSessionRuntime } from './sessionRuntime.js';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

function createOperationsFixture() {
  const subscribers = new Set<(event: OpenCodeRuntimeEvent) => void>();
  const operations = {
    readPermissionIntentChangeRefusal: intent => readOpenCodePermissionIntentChangeRefusal(undefined, intent),
    beginTurnLifecycle: vi.fn(),
    openSession: vi.fn(async () => 'provider-session-child'),
    sendTurnPrompt: vi.fn<OpenCodeRuntimeTurnOperations['sendTurnPrompt']>(async () => ({
      providerUserMessageId: 'provider-user-message-1',
    })),
    steerInFlightTurn: vi.fn(async () => ({
      providerUserMessageId: 'provider-user-message-steer',
    })),
    waitForTurnCompletion: vi.fn(async () => undefined),
    subscribeRuntimeEvents(handler) {
      subscribers.add(handler);
      return () => subscribers.delete(handler);
    },
    cancelTurn: vi.fn(async () => undefined),
    compactContext: vi.fn(async () => undefined),
    listSkills: vi.fn(async () => []),
    readSessionIdentity: vi.fn(() => ({ sessionId: 'provider-session-child' })),
    readModelCatalog: vi.fn<OpenCodeRuntimeTurnOperations['readModelCatalog']>(() => ({ observedAt: 0, models: null })),
    readModeCatalog: () => ({ observedAt: 0, modes: null, currentModeId: null }),
    isHappierAuthoredProviderUserMessageId: vi.fn(() => false),
    updateSessionRuntimeConfig: vi.fn(async () => undefined),
    handleProviderEvent: vi.fn(async () => undefined),
    resetOrDisposeRuntime: vi.fn(async () => undefined),
  } satisfies OpenCodeRuntimeTurnOperations;
  return {
    operations,
    publish(event: OpenCodeRuntimeEvent) {
      for (const subscriber of Array.from(subscribers)) subscriber(event);
    },
  };
}

function createRuntime(options: Readonly<{
  providerBinding?: AgentSessionProviderBinding;
  models?: Readonly<{
    bind(source: Readonly<{
      read(): Readonly<{
        models: readonly Readonly<{ id: string; name: string }>[];
        currentModelId?: string | null;
      }>;
      subscribe(listener: (snapshot: Readonly<{
        models: readonly Readonly<{ id: string; name: string }>[];
        currentModelId?: string | null;
      }>) => void): Readonly<{ dispose(): void }>;
    }>): Readonly<{ dispose(): void }>;
  }>;
  bindActiveSkillsReader?: (
    sessionId: string,
    reader: () => Promise<unknown>,
  ) => Readonly<{ dispose(): void }>;
  inputFiles?: NonNullable<Parameters<typeof createOpenCodeSessionRuntime>[0]['inputFiles']>;
  prepareTerminalPresentation?: NonNullable<Parameters<typeof createOpenCodeSessionRuntime>[0]['prepareTerminalPresentation']>;
}> = {}) {
  const fixture = createOperationsFixture();
  const disposeOperations = vi.fn(async () => undefined);
  const runtime = createOpenCodeSessionRuntime({
    operations: fixture.operations,
    request: {
      kind: 'create',
      sessionId: 'happier-session-child',
      cwd: '/repo',
      ...(options.providerBinding ? { providerBinding: options.providerBinding } : {}),
    },
    disposeOperations,
    ...(options.models ? { models: options.models } : {}),
    ...(options.inputFiles ? { inputFiles: options.inputFiles } : {}),
    ...(options.prepareTerminalPresentation
      ? { prepareTerminalPresentation: options.prepareTerminalPresentation }
      : {}),
    ...(options.bindActiveSkillsReader
      ? { bindActiveSkillsReader: options.bindActiveSkillsReader }
      : {}),
  });
  return { ...fixture, runtime, disposeOperations };
}

describe('createOpenCodeSessionRuntime', () => {
  it('exposes the server assembly provider CLI attach preparation without creating another owner', async () => {
    const prepareTerminalPresentation = vi.fn(async () => ({
      kind: 'provider_attach' as const,
      metadata: {
        path: '/repo',
        runtimeDescriptorV1: {
          v: 1 as const,
          agentId: 'opencode',
          agent: { backendMode: 'server', providerSessionId: 'provider-session-child' },
        },
      },
    }));
    const { runtime } = createRuntime({ prepareTerminalPresentation });

    await expect(runtime.prepareTerminalPresentation?.()).resolves.toEqual({
      kind: 'provider_attach',
      metadata: {
        path: '/repo',
        runtimeDescriptorV1: expect.objectContaining({ agentId: 'opencode' }),
      },
    });
    expect(prepareTerminalPresentation).toHaveBeenCalledOnce();
  });

  it('wakes an event-driven completion wait immediately on terminal provider events', async () => {
    const { runtime, publish } = createRuntime();
    publish({
      kind: 'turn-start',
      sessionId: 'happier-session-child',
      turnId: 'turn-event-driven-completion',
      emittedAtMs: 10,
    });

    const completion = runtime.waitForTurnCompletion();
    await Promise.resolve();
    publish({
      kind: 'turn-complete',
      sessionId: 'happier-session-child',
      turnId: 'turn-event-driven-completion',
      emittedAtMs: 11,
    });
    const outcome = await Promise.race([
      completion.then(() => 'resolved' as const),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 50)),
    ]);

    expect(outcome).toBe('resolved');
    await completion;
    await runtime.dispose();
  });

  it('publishes exact host input acceptance before a synchronously emitted turn start', async () => {
    const { runtime, operations, publish } = createRuntime();
    const events: Array<{ kind: string; turnId?: string }> = [];
    runtime.watch((event) => events.push(event));
    operations.beginTurnLifecycle.mockImplementationOnce(() => {
      publish({
        kind: 'turn-start',
        sessionId: 'happier-session-child',
        turnId: 'turn-1',
        emittedAtMs: 10,
      });
    });

    await expect(runtime.send({
      inputIds: ['input-1'],
      input: { text: 'Implement the cutover' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(operations.beginTurnLifecycle).toHaveBeenCalledWith('turn-1');
    expect(events.filter((event) => (
      event.kind === 'input-accepted' || event.kind === 'turn-start'
    ))).toEqual([
      expect.objectContaining({ kind: 'input-accepted' }),
      expect.objectContaining({ kind: 'turn-start', turnId: 'turn-1' }),
    ]);
  });

  it.each(['accepted', 'rejected', 'accepted after incumbent output burst'] as const)('settles an incumbent turn after the steer is %s', async custody => {
    const { runtime, operations, publish } = createRuntime();
    const events: Array<{ kind: string; turnId?: string }> = [];
    runtime.watch((event) => events.push(event));
    publish({
      kind: 'turn-start',
      sessionId: 'happier-session-child',
      turnId: 'turn-1',
      emittedAtMs: 10,
    });
    const steerAcknowledgement = createDeferred<Readonly<{
      providerUserMessageId: string;
    }>>();
    operations.steerInFlightTurn.mockReturnValueOnce(steerAcknowledgement.promise);

    const steering = runtime.send({
      inputIds: ['input-steer'],
      input: { text: 'Change direction' },
      delivery: { kind: 'steer', turnId: 'turn-1' },
    });
    if (custody === 'accepted after incumbent output burst') {
      const { preWatchReplayBufferMaxEvents } = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.p0MeasuredCandidates;
      for (let index = 0; index <= preWatchReplayBufferMaxEvents; index += 1) {
        publish({
          kind: 'transcript-agent-message-committed',
          sessionId: 'happier-session-child',
          agentId: 'opencode',
          localId: `incumbent-message-${index}`,
          body: { type: 'message', message: `Incumbent output ${index}` },
          emittedAtMs: 20,
        });
      }
      expect(events.filter(event => event.kind === 'transcript-message-committed')).toHaveLength(preWatchReplayBufferMaxEvents + 1);
    }
    publish({
      kind: 'turn-complete',
      sessionId: 'happier-session-child',
      turnId: 'turn-1',
      emittedAtMs: 20,
    });
    expect(events.filter((event) => event.kind === 'turn-complete')).toEqual([]);
    expect(events.filter((event) => event.kind === 'input-accepted')).toEqual([]);

    if (custody !== 'rejected') {
      steerAcknowledgement.resolve({ providerUserMessageId: 'provider-user-message-steer' });
      await expect(steering).resolves.toEqual({ status: 'admitted' });
    } else {
      steerAcknowledgement.reject(new Error('Steer refused by OpenCode'));
      await expect(steering).resolves.toMatchObject({ status: 'rejected' });
    }

    expect(events.filter((event) => (
      event.kind === 'input-accepted' || event.kind === 'input-rejected' || event.kind === 'turn-complete'
    ))).toEqual([
      expect.objectContaining({ kind: custody === 'rejected' ? 'input-rejected' : 'input-accepted' }),
      expect.objectContaining({ kind: 'turn-complete', turnId: 'turn-1' }),
    ]);
    expect(operations.cancelTurn).not.toHaveBeenCalled();
  });

  it('publishes strict native identity, custody, lifecycle, tool, and transcript events', async () => {
    const { runtime, operations, publish } = createRuntime();
    const events: unknown[] = [];
    runtime.watch((event) => events.push(event));

    await expect(runtime.send({
      inputIds: ['input-1'],
      input: { text: 'Implement the cutover' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    publish({
      kind: 'turn-start',
      sessionId: 'happier-session-child',
      turnId: 'turn-1',
      emittedAtMs: 10,
    });
    publish({
      kind: 'tool-call',
      sessionId: 'happier-session-child',
      turnId: 'turn-1',
      toolCallId: 'tool-1',
      toolName: 'bash',
      toolInput: { command: 'pwd' },
      emittedAtMs: 11,
    });
    publish({
      kind: 'transcript-agent-message-committed',
      sessionId: 'happier-session-child',
      agentId: 'opencode',
      localId: 'message-1',
      body: { type: 'message', message: 'Done' },
      emittedAtMs: 12,
    });
    publish({
      kind: 'turn-complete',
      sessionId: 'happier-session-child',
      turnId: 'turn-1',
      emittedAtMs: 13,
    });

    expect(operations.sendTurnPrompt).toHaveBeenCalledWith(
      'Implement the cutover',
      expect.objectContaining({
        localInputId: 'input-1',
        localInputIds: ['input-1'],
      }),
    );
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'provider-session-id',
        providerSessionId: 'provider-session-child',
      }),
      expect.objectContaining({
        kind: 'input-accepted',
        inputIds: ['input-1'],
        delivery: { kind: 'newTurn', turnId: 'turn-1' },
      }),
      expect.objectContaining({
        kind: 'tool-call',
        toolCallId: 'tool-1',
        input: { command: 'pwd' },
      }),
      expect.objectContaining({
        kind: 'transcript-message-committed',
        messageId: 'message-1',
        role: 'assistant',
        text: 'Done',
      }),
      expect.objectContaining({ kind: 'turn-complete', turnId: 'turn-1' }),
    ]));
    for (const event of events) {
      expect(AgentSessionRuntimeEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it('preserves a declared runtime issue source in bounded diagnostic details', () => {
    const { runtime, publish } = createRuntime();
    const events: unknown[] = [];
    runtime.watch((event) => events.push(event));

    publish({
      kind: 'turn-failed',
      sessionId: 'happier-session-child',
      turnId: 'turn-provider-error',
      emittedAtMs: 14,
      issue: {
        v: 1,
        code: 'opencode_provider_session_error',
        source: 'agent_session_error',
        occurredAt: 14,
        agentId: 'opencode',
        sanitizedPreview: 'Native provider detail.',
      },
    });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-failed',
        diagnostic: expect.objectContaining({
          code: 'opencode_provider_session_error',
          details: {
            v: 1,
            source: 'agent_session_error',
            agentId: 'opencode',
          },
        }),
      }),
    ]));
  });

  it('reports unknown input custody instead of also accepting a failed provider write', async () => {
    const { runtime, operations, publish } = createRuntime();
    const events: Array<{ kind: string }> = [];
    runtime.watch((event) => events.push(event));
    operations.sendTurnPrompt.mockImplementationOnce(async () => {
      publish({
        kind: 'turn-failed',
        sessionId: 'happier-session-child',
        turnId: 'turn-1',
        emittedAtMs: 20,
        issue: {
          v: 1,
          code: 'opencode_prompt_submission_failed',
          source: 'agent_session_error',
          occurredAt: 20,
          agentId: 'opencode',
          sanitizedPreview: 'connection reset',
        },
      });
    });

    await expect(runtime.send({
      inputIds: ['input-1'],
      input: { text: 'Do it' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(events.some((event) => event.kind === 'input-custody-unknown')).toBe(true);
    expect(events.some((event) => event.kind === 'input-accepted')).toBe(false);
    expect(events.some((event) => event.kind === 'turn-failed')).toBe(false);
  });

  it('preserves a pre-dispatch operations rejection as input-rejected when no ambiguous turn failure was emitted', async () => {
    const { runtime, operations } = createRuntime();
    const events: Array<{ kind: string; inputIds?: readonly string[] }> = [];
    runtime.watch((event) => events.push(event));
    operations.sendTurnPrompt.mockRejectedValueOnce(
      new Error('OpenCode server became unavailable before prompt submission'),
    );

    await expect(runtime.send({
      inputIds: ['input-pre-dispatch-rejected'],
      input: { text: 'Do not dispatch this prompt' },
      delivery: { kind: 'newTurn', turnId: 'turn-pre-dispatch-rejected' },
    })).resolves.toMatchObject({
      status: 'rejected',
      retryable: true,
      diagnostic: { code: 'opencode_input_rejected' },
    });

    expect(events.filter((event) => (
      event.kind === 'input-rejected'
      || event.kind === 'input-custody-unknown'
      || event.kind === 'input-accepted'
    ))).toEqual([
      expect.objectContaining({
        kind: 'input-rejected',
        inputIds: ['input-pre-dispatch-rejected'],
      }),
    ]);
    expect(operations.sendTurnPrompt).toHaveBeenCalledTimes(1);
  });

  it('delegates cancellation, configuration, and disposal to the one OpenCode owner', async () => {
    const { runtime, operations, publish, disposeOperations } = createRuntime();
    runtime.watch(() => undefined);
    publish({
      kind: 'turn-start',
      sessionId: 'happier-session-child',
      turnId: 'turn-1',
      emittedAtMs: 10,
    });

    await expect(runtime.cancel?.({
      turnId: 'turn-1',
      reason: 'user',
    })).resolves.toEqual({ status: 'requested', turnId: 'turn-1' });
    expect(operations.cancelTurn).toHaveBeenCalledTimes(1);

    await expect(runtime.updateConfiguration?.({
      mode: { value: null, updatedAtMs: 1 },
      model: { value: 'anthropic/sonnet', updatedAtMs: 1 },
      permissionIntent: { value: null, updatedAtMs: 1 },
      options: {
        opencodeBackendMode: { value: 'server', updatedAtMs: 1 },
        reasoning_effort: { value: 'high', updatedAtMs: 1 },
      },
    })).resolves.toEqual({
      status: 'applied',
      changed: ['model', 'options.reasoning_effort'],
    });
    expect(operations.updateSessionRuntimeConfig.mock.calls).toEqual([
      [{ modelId: 'anthropic/sonnet', configOption: { id: 'reasoning_effort', value: 'high' } }],
    ]);

    await runtime.dispose();
    expect(disposeOperations).toHaveBeenCalledTimes(1);
  });

  it('rejects launch-only permission changes before applying otherwise valid live configuration', async () => {
    const { runtime, operations } = createRuntime();

    await expect(runtime.updateConfiguration?.({
      mode: { value: null, updatedAtMs: 1 },
      model: { value: 'anthropic/sonnet', updatedAtMs: 1 },
      permissionIntent: { value: 'safe-yolo', updatedAtMs: 1 },
      options: {
        reasoning_effort: { value: 'high', updatedAtMs: 1 },
      },
    })).resolves.toMatchObject({
      status: 'unsupported',
      diagnostic: {
        code: 'opencode_permission_intent_update_requires_provider_restart',
      },
    });
    expect(operations.updateSessionRuntimeConfig).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a stale turn id while a different OpenCode turn is active',
      'turn-stale',
      'turn-current',
    ],
    [
      'a turn id against an idle OpenCode runtime with no active turn',
      'turn-current',
      null,
    ],
  ] as const)('does not cancel %s', async (_description, requestedTurnId, activeTurnId) => {
    const { runtime, operations, publish } = createRuntime();
    runtime.watch(() => undefined);
    if (activeTurnId !== null) {
      publish({
        kind: 'turn-start',
        sessionId: 'happier-session-child',
        turnId: activeTurnId,
        emittedAtMs: 10,
      });
    }

    await expect(runtime.cancel?.({
      turnId: requestedTurnId,
      reason: 'user',
    })).resolves.toEqual({ status: 'notRunning' });

    expect(operations.cancelTurn).not.toHaveBeenCalled();
  });

  it('returns cancellation unavailable without claiming that the active turn was cancelled', async () => {
    const { runtime, operations, publish } = createRuntime();
    runtime.watch(() => undefined);
    publish({
      kind: 'turn-start',
      sessionId: 'happier-session-child',
      turnId: 'turn-cancel-failed',
      emittedAtMs: 10,
    });
    operations.cancelTurn.mockRejectedValueOnce(new Error('provider abort failed'));

    await expect(runtime.cancel?.({
      turnId: 'turn-cancel-failed',
      reason: 'user',
    })).resolves.toMatchObject({
      status: 'unavailable',
      diagnostic: { code: 'opencode_cancellation_unavailable' },
    });

    await expect(runtime.cancel?.({
      turnId: 'turn-cancel-failed',
      reason: 'user',
    })).resolves.toEqual({
      status: 'requested',
      turnId: 'turn-cancel-failed',
    });
    expect(operations.cancelTurn).toHaveBeenCalledTimes(2);
  });

  it('binds the private active skills reader to the host session and releases it on dispose', async () => {
    let readSkills: (() => Promise<unknown>) | null = null;
    const disposeBinding = vi.fn();
    const bindActiveSkillsReader = vi.fn((sessionId: string, reader: () => Promise<unknown>) => {
      readSkills = reader;
      return { dispose: disposeBinding };
    });
    const { runtime, operations } = createRuntime({ bindActiveSkillsReader });
    operations.listSkills.mockResolvedValueOnce([{
      name: 'reviewer',
      displayName: 'Reviewer',
      enabled: true,
    }]);

    expect(bindActiveSkillsReader).toHaveBeenCalledWith(
      'happier-session-child',
      expect.any(Function),
    );
    await expect(readSkills?.()).resolves.toEqual([{
      name: 'reviewer',
      displayName: 'reviewer',
      enabled: true,
      origin: 'opencode_native',
    }]);

    await runtime.dispose();
    expect(disposeBinding).toHaveBeenCalledTimes(1);
  });

  it('returns a typed rejection instead of claiming an unselectable model was applied', async () => {
    const { runtime, operations } = createRuntime();
    operations.updateSessionRuntimeConfig.mockRejectedValueOnce(
      new Error('OpenCode model is not selectable'),
    );

    await expect(runtime.updateConfiguration?.({
      mode: { value: null, updatedAtMs: 1 },
      model: { value: 'missing/model', updatedAtMs: 1 },
      permissionIntent: { value: null, updatedAtMs: 1 },
      options: {},
    })).resolves.toMatchObject({
      status: 'rejected',
      diagnostic: { code: 'opencode_configuration_rejected' },
    });
  });

  it('publishes the effective model only after native model evidence', async () => {
    let modelSource: {
      read(): Readonly<{
        models: readonly Readonly<{ id: string; name: string }>[];
        currentModelId?: string | null;
      }>;
      subscribe(listener: (snapshot: Readonly<{
        models: readonly Readonly<{ id: string; name: string }>[];
        currentModelId?: string | null;
      }>) => void): Readonly<{ dispose(): void }>;
    } | null = null;
    const disposeModels = vi.fn();
    const models = {
      bind: vi.fn((source) => {
        modelSource = source;
        return { dispose: disposeModels };
      }),
    };
    const { runtime, operations, publish } = createRuntime({ models });
    operations.sendTurnPrompt.mockResolvedValueOnce({
      providerUserMessageId: 'provider-user-message-model',
    });

    expect(modelSource?.read()).toEqual({ observedAt: 0, models: [], currentModelId: null });
    await runtime.send({
      inputIds: ['input-model'],
      input: { text: 'Use Sonnet' },
      delivery: { kind: 'newTurn', turnId: 'turn-model' },
    });
    expect(modelSource?.read().currentModelId).toBeNull();
    operations.readModelCatalog.mockReturnValue({ observedAt: 0, models: null, currentModelId: 'anthropic/sonnet' });
    publish({ kind: 'model-catalog-observed', sessionId: 'happier-session-child', emittedAtMs: 1 });

    expect(modelSource?.read()).toEqual({
      observedAt: 0,
      models: [{ id: 'anthropic/sonnet', name: 'anthropic/sonnet' }],
      currentModelId: 'anthropic/sonnet',
    });
    await runtime.dispose();
    expect(disposeModels).toHaveBeenCalledTimes(1);
  });

  it('does not substitute configured Provider intent for missing native readback', async () => {
    let modelSource: {
      read(): Readonly<{
        models: readonly Readonly<{ id: string; name: string }>[];
        currentModelId?: string | null;
      }>;
      subscribe(listener: (snapshot: Readonly<{
        models: readonly Readonly<{ id: string; name: string }>[];
        currentModelId?: string | null;
      }>) => void): Readonly<{ dispose(): void }>;
    } | null = null;
    const models = {
      bind: vi.fn((source) => {
        modelSource = source;
        return { dispose() {} };
      }),
    };
    const providerBinding: AgentSessionProviderBinding = {
      connectionId: 'pc_opencode_provider',
      model: { id: 'vendor/gateway-model', name: 'Gateway model' },
      upstream: {
        protocol: 'openai-chat',
        normalizedUrl: 'https://gateway.example.test/v1',
        credential: 'none',
      },
      materialization: {
        v: 1,
        kind: 'configFile',
        rootPath: '/tmp/opencode-provider-binding',
        relativePaths: ['opencode/opencode.json'],
      },
    };
    const { runtime, operations } = createRuntime({ models, providerBinding });
    operations.sendTurnPrompt.mockResolvedValueOnce({
      providerUserMessageId: 'provider-user-message-private-model',
    });

    await runtime.send({
      inputIds: ['input-provider-model'],
      input: { text: 'Use the configured provider model' },
      delivery: { kind: 'newTurn', turnId: 'turn-provider-model' },
    });

    expect(modelSource?.read()).toEqual({
      observedAt: 0,
      models: [],
      catalogConfidence: 'account_unverified',
      currentModelId: null,
    });
  });

  it('fails closed when manual compaction instructions cannot be represented by OpenCode', async () => {
    const { runtime, operations } = createRuntime();

    await expect(runtime.compact?.({
      compactionId: 'compact-1',
      trigger: 'manual',
      instructions: 'Keep the release evidence.',
    })).resolves.toMatchObject({
      status: 'unsupported',
      retryable: false,
      diagnostic: {
        code: 'opencode_compaction_instructions_unsupported',
        message: expect.stringContaining(' /compact '),
      },
    });

    expect(operations.compactContext).not.toHaveBeenCalled();
  });

  it('publishes the exact incoming user message of the selected turn before a successor exists', async () => {
    const { runtime, publish } = createRuntime();
    const events: Array<{
      kind: string;
      turnId?: string;
      providerCheckpoint?: unknown;
    }> = [];
    runtime.watch((event) => events.push(event));

    await runtime.send({
      inputIds: ['input-1'],
      input: { text: 'First' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    });
    publish({
      kind: 'turn-complete',
      sessionId: 'happier-session-child',
      turnId: 'turn-1',
      emittedAtMs: 10,
    });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-rollback-boundary',
        turnId: 'turn-1',
        inputId: 'input-1',
        providerCheckpoint: {
          kind: 'opencode_incoming_message_id',
          messageId: 'provider-user-message-1',
        },
      }),
    ]));
  });

  it('keeps the incoming message bound to its turn when provider completion arrives during submission', async () => {
    const { runtime, operations, publish } = createRuntime();
    const events: Array<{
      kind: string;
      turnId?: string;
      providerCheckpoint?: unknown;
    }> = [];
    runtime.watch((event) => events.push(event));

    await runtime.send({
      inputIds: ['input-1'],
      input: { text: 'First' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    });
    publish({
      kind: 'turn-complete',
      sessionId: 'happier-session-child',
      turnId: 'turn-1',
      emittedAtMs: 10,
    });
    operations.sendTurnPrompt.mockImplementationOnce(async () => {
      publish({
        kind: 'turn-start',
        sessionId: 'happier-session-child',
        turnId: 'turn-2',
        emittedAtMs: 20,
      });
      publish({
        kind: 'turn-complete',
        sessionId: 'happier-session-child',
        turnId: 'turn-2',
        emittedAtMs: 21,
      });
      return {
        providerUserMessageId: 'provider-next-user-message',
      };
    });

    await expect(runtime.send({
      inputIds: ['input-2'],
      input: { text: 'Second' },
      delivery: { kind: 'newTurn', turnId: 'turn-2' },
    })).resolves.toEqual({ status: 'admitted' });
    operations.sendTurnPrompt.mockResolvedValueOnce({
      providerUserMessageId: 'provider-third-user-message',
    });
    await expect(runtime.send({
      inputIds: ['input-3'],
      input: { text: 'Third' },
      delivery: { kind: 'newTurn', turnId: 'turn-3' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(events.filter((event) => event.kind === 'turn-rollback-boundary')).toEqual([
      expect.objectContaining({
        kind: 'turn-rollback-boundary',
        turnId: 'turn-1',
        providerCheckpoint: {
          kind: 'opencode_incoming_message_id',
          messageId: 'provider-user-message-1',
        },
      }),
      expect.objectContaining({
        kind: 'turn-rollback-boundary',
        turnId: 'turn-2',
        providerCheckpoint: {
          kind: 'opencode_incoming_message_id',
          messageId: 'provider-next-user-message',
        },
      }),
      expect.objectContaining({
        kind: 'turn-rollback-boundary',
        turnId: 'turn-3',
        providerCheckpoint: {
          kind: 'opencode_incoming_message_id',
          messageId: 'provider-third-user-message',
        },
      }),
    ]);
  });

  it('keeps acceptance and reports incomplete output at the exact terminal when committed messages fill the buffer', async () => {
    const { runtime, operations, publish } = createRuntime();
    const events: Array<{ kind: string }> = [];
    runtime.watch((event) => events.push(event));
    operations.sendTurnPrompt.mockImplementationOnce(async () => {
      const maxEvents = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1
        .p0MeasuredCandidates
        .preWatchReplayBufferMaxEvents;
      for (let index = 0; index <= maxEvents; index += 1) {
        publish({
          kind: 'transcript-agent-message-committed',
          sessionId: 'happier-session-child',
          agentId: 'opencode',
          localId: `buffered-message-${index}`,
          body: { type: 'message', message: `Buffered ${index}` },
          emittedAtMs: 30 + index,
        });
      }
      publish({
        kind: 'turn-complete',
        sessionId: 'happier-session-child',
        turnId: 'turn-overflow',
        emittedAtMs: 31 + maxEvents,
      });
      return {
        providerUserMessageId: 'provider-overflow-message',
      };
    });
    await expect(runtime.send({
      inputIds: ['input-overflow'],
      input: { text: 'Overflow the pre-admission buffer' },
      delivery: { kind: 'newTurn', turnId: 'turn-overflow' },
    })).resolves.toEqual({ status: 'admitted' });

    expect(operations.cancelTurn).not.toHaveBeenCalled();
    expect(events.filter((event) => event.kind.startsWith('input-') || event.kind === 'turn-complete' || event.kind === 'turn-failed')).toEqual([
      expect.objectContaining({ kind: 'input-accepted', inputIds: ['input-overflow'] }),
      expect.objectContaining({
        kind: 'turn-failed', turnId: 'turn-overflow',
        diagnostic: expect.objectContaining({ code: 'agent_session_pre_admission_output_incomplete' }),
      }),
    ]);
  });

  it('returns unknown custody and releases pending buffered state when disposed during provider acknowledgement', async () => {
    const { runtime, operations, publish, disposeOperations } = createRuntime();
    const events: Array<{ kind: string; inputIds?: readonly string[] }> = [];
    runtime.watch((event) => events.push(event));
    const promptAcknowledgement = createDeferred<Readonly<{
      providerUserMessageId: string;
    }>>();
    operations.sendTurnPrompt.mockImplementationOnce(async (_prompt, meta) => {
      meta?.onDispatch?.();
      return await promptAcknowledgement.promise;
    });

    const sending = runtime.send({
      inputIds: ['input-disposed'],
      input: { text: 'Wait for provider acknowledgement' },
      delivery: { kind: 'newTurn', turnId: 'turn-disposed' },
    });
    publish({
      kind: 'turn-start',
      sessionId: 'happier-session-child',
      turnId: 'turn-disposed',
      emittedAtMs: 40,
    });

    await runtime.dispose();
    expect(events.filter((event) => event.kind === 'input-custody-unknown')).toEqual([
      expect.objectContaining({
        kind: 'input-custody-unknown',
        inputIds: ['input-disposed'],
      }),
    ]);
    promptAcknowledgement.resolve({
      providerUserMessageId: 'provider-disposed-message',
    });

    await expect(sending).resolves.toMatchObject({
      status: 'unavailable',
      retryable: false,
      diagnostic: { code: 'opencode_input_custody_unknown' },
    });
    expect(disposeOperations).toHaveBeenCalledTimes(1);
    expect(events.some((event) => event.kind === 'input-accepted')).toBe(false);
    expect(events.some((event) => event.kind === 'input-rejected')).toBe(false);
    expect(events.some((event) => event.kind === 'turn-start')).toBe(false);
  });

  it('returns unknown custody when a projection listener disposes before input acceptance', async () => {
    let modelSource: {
      read(): Readonly<{
        models: readonly Readonly<{ id: string; name: string }>[];
        currentModelId?: string | null;
      }>;
      subscribe(listener: (snapshot: Readonly<{
        models: readonly Readonly<{ id: string; name: string }>[];
        currentModelId?: string | null;
      }>) => void): Readonly<{ dispose(): void }>;
    } | null = null;
    const models = {
      bind: vi.fn((source) => {
        modelSource = source;
        return { dispose: vi.fn() };
      }),
    };
    const { runtime, operations, publish } = createRuntime({ models });
    const events: Array<{ kind: string; inputIds?: readonly string[] }> = [];
    runtime.watch((event) => events.push(event));
    modelSource?.subscribe((snapshot) => {
      if (snapshot.currentModelId) void runtime.dispose();
    });
    operations.sendTurnPrompt.mockImplementationOnce(async (_prompt, meta) => {
      meta?.onDispatch?.();
      operations.readModelCatalog.mockReturnValue({ observedAt: 0, models: null, currentModelId: 'anthropic/sonnet' });
      publish({ kind: 'model-catalog-observed', sessionId: 'happier-session-child', emittedAtMs: 1 });
      return { providerUserMessageId: 'provider-projection-dispose-message' };
    });

    await expect(runtime.send({
      inputIds: ['input-projection-dispose'],
      input: { text: 'Dispose from the model projection' },
      delivery: { kind: 'newTurn', turnId: 'turn-projection-dispose' },
    })).resolves.toMatchObject({
      status: 'unavailable',
      retryable: false,
      diagnostic: { code: 'opencode_input_custody_unknown' },
    });
    expect(events.filter((event) => (
      event.kind === 'input-custody-unknown'
      || event.kind === 'input-accepted'
      || event.kind === 'input-rejected'
    ))).toEqual([
      expect.objectContaining({
        kind: 'input-custody-unknown',
        inputIds: ['input-projection-dispose'],
      }),
    ]);
  });

  it('does not misreport a waiting follow-up as rejected when disposal happens before provider work', async () => {
    const { runtime, operations, publish } = createRuntime();
    const events: Array<{ kind: string; inputIds?: readonly string[] }> = [];
    runtime.watch((event) => events.push(event));
    await runtime.send({
      inputIds: ['input-active'],
      input: { text: 'Keep working' },
      delivery: { kind: 'newTurn', turnId: 'turn-active' },
    });
    publish({
      kind: 'turn-start',
      sessionId: 'happier-session-child',
      turnId: 'turn-active',
      emittedAtMs: 50,
    });
    const turnCompletion = createDeferred<void>();
    operations.waitForTurnCompletion.mockReturnValueOnce(turnCompletion.promise);

    const following = runtime.send({
      inputIds: ['input-following'],
      input: { text: 'Afterward' },
      delivery: {
        kind: 'followUp',
        turnId: 'turn-following',
        afterTurnId: 'turn-active',
      },
    });
    publish({
      kind: 'turn-failed',
      sessionId: 'happier-session-child',
      turnId: 'turn-active',
      emittedAtMs: 51,
      issue: {
        v: 1,
        code: 'opencode_prompt_submission_failed',
        source: 'agent_session_error',
        occurredAt: 51,
        agentId: 'opencode',
        sanitizedPreview: 'prior active turn failed',
      },
    });
    expect(events.some((event) => (
      event.kind === 'input-custody-unknown'
      && event.inputIds?.includes('input-following')
    ))).toBe(false);
    await runtime.dispose();
    turnCompletion.resolve();

    await expect(following).resolves.toMatchObject({
      status: 'unavailable',
      retryable: false,
      diagnostic: { code: 'opencode_runtime_disposed' },
    });
    expect(operations.sendTurnPrompt).toHaveBeenCalledTimes(1);
    expect(events.some((event) => (
      (
        event.kind === 'input-accepted'
        || event.kind === 'input-rejected'
        || event.kind === 'input-custody-unknown'
      )
      && event.inputIds?.includes('input-following')
    ))).toBe(false);
  });

  it('rejects competing sends before a second provider write without overwriting first-send custody', async () => {
    const { runtime, operations } = createRuntime();
    const events: Array<{ kind: string; inputIds?: readonly string[] }> = [];
    runtime.watch((event) => events.push(event));
    const promptAcknowledgement = createDeferred<Readonly<{
      providerUserMessageId: string;
    }>>();
    operations.sendTurnPrompt.mockReturnValueOnce(promptAcknowledgement.promise);

    const firstSend = runtime.send({
      inputIds: ['input-first'],
      input: { text: 'First provider write' },
      delivery: { kind: 'newTurn', turnId: 'turn-first' },
    });
    const competingRequests = [
      {
        inputIds: ['input-new-turn'],
        input: { text: 'Competing new turn' },
        delivery: { kind: 'newTurn', turnId: 'turn-new' },
      },
      {
        inputIds: ['input-steer'],
        input: { text: 'Competing steer' },
        delivery: { kind: 'steer', turnId: 'turn-first' },
      },
      {
        inputIds: ['input-follow-up'],
        input: { text: 'Competing follow-up' },
        delivery: {
          kind: 'followUp',
          turnId: 'turn-follow-up',
          afterTurnId: 'turn-first',
        },
      },
    ] as const;

    for (const request of competingRequests) {
      await expect(runtime.send(request)).resolves.toMatchObject({
        status: 'unavailable',
        retryable: true,
        diagnostic: { code: 'opencode_input_submission_in_flight' },
      });
    }
    expect(operations.sendTurnPrompt).toHaveBeenCalledTimes(1);
    expect(operations.steerInFlightTurn).not.toHaveBeenCalled();
    expect(events.some((event) => (
      event.inputIds?.some((inputId) => inputId !== 'input-first')
    ))).toBe(false);

    promptAcknowledgement.resolve({
      providerUserMessageId: 'provider-first-message',
    });
    await expect(firstSend).resolves.toEqual({ status: 'admitted' });
    expect(events.filter((event) => (
      event.kind === 'input-accepted'
      || event.kind === 'input-rejected'
      || event.kind === 'input-custody-unknown'
    ))).toEqual([
      expect.objectContaining({
        kind: 'input-accepted',
        inputIds: ['input-first'],
      }),
    ]);
  });

  it('allows an active-turn steer while a follow-up waits before provider submission', async () => {
    const { runtime, operations, publish } = createRuntime();
    await runtime.send({
      inputIds: ['input-active'],
      input: { text: 'Keep working' },
      delivery: { kind: 'newTurn', turnId: 'turn-active' },
    });
    publish({
      kind: 'turn-start',
      sessionId: 'happier-session-child',
      turnId: 'turn-active',
      emittedAtMs: 60,
    });
    const turnCompletion = createDeferred<void>();
    operations.waitForTurnCompletion.mockReturnValueOnce(turnCompletion.promise);

    const following = runtime.send({
      inputIds: ['input-following'],
      input: { text: 'Afterward' },
      delivery: {
        kind: 'followUp',
        turnId: 'turn-following',
        afterTurnId: 'turn-active',
      },
    });
    await expect(runtime.send({
      inputIds: ['input-steer'],
      input: { text: 'Change direction now' },
      delivery: { kind: 'steer', turnId: 'turn-active' },
    })).resolves.toEqual({ status: 'admitted' });

    publish({
      kind: 'turn-complete',
      sessionId: 'happier-session-child',
      turnId: 'turn-active',
      emittedAtMs: 61,
    });
    turnCompletion.resolve();
    await expect(following).resolves.toEqual({ status: 'admitted' });
    expect(operations.steerInFlightTurn).toHaveBeenCalledTimes(1);
    expect(operations.sendTurnPrompt).toHaveBeenCalledTimes(2);
  });

  it('admits a follow-up only after the active turn reaches provider terminal evidence', async () => {
    const { runtime, operations, publish } = createRuntime();
    const events: Array<{ kind: string; inputIds?: readonly string[] }> = [];
    runtime.watch((event) => events.push(event));
    await runtime.send({
      inputIds: ['input-1'],
      input: { text: 'First' },
      delivery: { kind: 'newTurn', turnId: 'turn-1' },
    });
    publish({
      kind: 'turn-start',
      sessionId: 'happier-session-child',
      turnId: 'turn-1',
      emittedAtMs: 10,
    });
    operations.waitForTurnCompletion.mockImplementationOnce(async () => {
      publish({
        kind: 'turn-complete',
        sessionId: 'happier-session-child',
        turnId: 'turn-1',
        emittedAtMs: 20,
      });
    });

    await expect(runtime.send({
      inputIds: ['input-follow-up'],
      input: { text: 'Continue' },
      delivery: {
        kind: 'followUp',
        turnId: 'turn-2',
        afterTurnId: 'turn-1',
      },
    })).resolves.toEqual({ status: 'admitted' });

    expect(operations.waitForTurnCompletion).toHaveBeenCalled();
    expect(operations.beginTurnLifecycle).toHaveBeenCalled();
    expect(operations.sendTurnPrompt).toHaveBeenCalledWith(
      'Continue',
      expect.objectContaining({ localInputId: 'input-follow-up' }),
    );
    const priorTurnCompleteIndex = events.findIndex((event) => event.kind === 'turn-complete');
    const followUpAcceptedIndex = events.findIndex((event) => (
      event.kind === 'input-accepted' && event.inputIds?.includes('input-follow-up')
    ));
    expect(priorTurnCompleteIndex).toBeGreaterThanOrEqual(0);
    expect(followUpAcceptedIndex).toBeGreaterThan(priorTurnCompleteIndex);
  });

  it('rejects unsupported structured input before beginning a provider turn', async () => {
    const { runtime, operations } = createRuntime();

    await expect(runtime.send({
      inputIds: ['input-unsafe-image'],
      input: {
        text: '',
        structuredInput: {
          v: 1,
          imageInputs: [{
            id: 'image-unsafe',
            kind: 'image',
            url: 'javascript:alert(1)',
          }],
        },
      },
      delivery: { kind: 'newTurn', turnId: 'turn-unsafe-image' },
    })).resolves.toMatchObject({
      status: 'rejected',
      retryable: false,
    });

    expect(operations.beginTurnLifecycle).not.toHaveBeenCalled();
    expect(operations.sendTurnPrompt).not.toHaveBeenCalled();
  });

  it.each([true, false])('submits the Workflow render batch only when both images are host-verified (%s)', async bothVerified => {
    const baseline = { id: 'baseline-artifact', kind: 'image' as const, mimeType: 'image/png',
      url: 'data:image/png;base64,iVBORw0KGgo=' };
    const draft = { id: 'draft-artifact', kind: 'image' as const, mimeType: 'image/png',
      url: 'data:image/png;base64,iVBORw0KGgoA' };
    const verified = bothVerified ? [baseline, draft] : [baseline];
    const readVerifiedImage: AgentSessionInputFilesService['readVerifiedImage'] = async image => {
      if (image.kind !== 'image') return null;
      const match = verified.find(candidate => candidate.id === image.id && candidate.url === image.url
        && candidate.mimeType === image.mimeType);
      return match ? { url: match.url, mimeType: match.mimeType } : null;
    };
    const { runtime, operations } = createRuntime({ inputFiles: { readVerifiedImage } });

    const outcome = await runtime.send({
      inputIds: ['judge-turn'],
      input: { text: 'Compare the two rendered frames', structuredInput: { v: 1, imageInputs: [baseline, draft] } },
      delivery: { kind: 'newTurn', turnId: 'turn-judge' },
    });

    if (bothVerified) {
      expect(outcome).toMatchObject({ status: 'admitted' });
      expect(operations.sendTurnPrompt).toHaveBeenCalledWith(
        'Compare the two rendered frames',
        expect.objectContaining({ promptParts: [
          { type: 'text', text: 'Compare the two rendered frames' },
          { type: 'file', mime: baseline.mimeType, url: baseline.url },
          { type: 'file', mime: draft.mimeType, url: draft.url },
        ] }),
      );
    } else {
      expect(outcome).toMatchObject({ status: 'rejected', retryable: false });
      expect(operations.sendTurnPrompt).not.toHaveBeenCalled();
    }
  });

  const imageTurn = {
    inputIds: ['input-image'],
    input: {
      text: 'Inspect this',
      structuredInput: {
        v: 1,
        imageInputs: [{
          id: 'image-verified',
          kind: 'localImage',
          path: '.happier/uploads/messages/message-1/screen.png',
          mimeType: 'image/png',
          sha256: 'a'.repeat(64),
          sizeBytes: 123,
          provenance: { kind: 'sessionAttachmentUpload' },
        }],
      },
    },
    delivery: { kind: 'newTurn', turnId: 'turn-image' },
  } satisfies AgentSessionSendRequest;

  it.each([
    { id: 'vendor/selected', imageInput: 'unknown' },
    { id: 'vendor/selected', imageInput: 'unsupported' },
    { id: 'vendor/selected:2', imageInput: 'unsupported' },
  ] as const)('admits a host-verified image for $id only if image input is not ruled out ($imageInput)', async ({ id, imageInput }) => {
    const readVerifiedImage = vi.fn(async () => ({
      url: 'data:image/png;base64,iVBORw0KGgo=',
      mimeType: 'image/png',
      filename: 'screen.png',
    }));
    const { runtime, operations } = createRuntime({
      inputFiles: { readVerifiedImage },
      providerBinding: {
        connectionId: 'pc_studio',
        model: { id, name: 'Selected model', capabilities: { imageInput } },
        upstream: { protocol: 'openai-chat', normalizedUrl: 'http://127.0.0.1:7777/v1', credential: 'none' },
        materialization: { v: 1, kind: 'configFile', rootPath: '/fixture', relativePaths: ['opencode/opencode.json'] },
      },
    });

    const outcome = await runtime.send(imageTurn);

    if (imageInput === 'unsupported') {
      expect(outcome).toMatchObject({ status: 'rejected', retryable: false, diagnostic: {
        message: 'The selected model does not accept image attachments.',
        details: { failureCause: { code: MODEL_IMAGE_INPUT_UNSUPPORTED_CODE } },
      } });
      expect(operations.sendTurnPrompt).not.toHaveBeenCalled();
      return;
    }
    expect(outcome).toEqual({ status: 'admitted' });
    expect(operations.sendTurnPrompt).toHaveBeenCalledWith(
      'Inspect this',
      expect.objectContaining({
        promptParts: [
          { type: 'text', text: 'Inspect this' },
          {
            type: 'file',
            mime: 'image/png',
            filename: 'screen.png',
            url: 'data:image/png;base64,iVBORw0KGgo=',
          },
        ],
      }),
    );
  });

  it('refuses a Run image with the same typed reason when the selected model has no image input', async () => {
    const { operations } = createOperationsFixture();
    const runtime = createOpenCodeExecutionRunConversation({
      operations,
      executionRunId: 'run-image',
      modelImageInput: 'unsupported',
      disposeOperations: operations.resetOrDisposeRuntime,
    });

    await expect(runtime.send(imageTurn)).resolves.toMatchObject({
      status: 'rejected',
      retryable: false,
      diagnostic: {
        message: 'The selected model does not accept image attachments.',
        details: { failureCause: { code: MODEL_IMAGE_INPUT_UNSUPPORTED_CODE } },
      },
    });
    expect(operations.sendTurnPrompt).not.toHaveBeenCalled();
    await runtime.dispose();
  });
});
