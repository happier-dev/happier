import { describe, expect, it, vi } from 'vitest';

import { createTestAcpRuntime as createAcpRuntime } from '@/testkit/backends/acpRuntime';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata, PermissionMode, UserMessage } from '@/api/types';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { runPermissionModePromptLoop } from './runPermissionModePromptLoop';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt } from '@/agent/runtime/permission/permissionModeQueuedPrompt';
import { createRuntimeOverrideSynchronizers } from './createRuntimeOverrideSynchronizers';
import { formatProviderPromptErrorMessage } from './formatProviderPromptErrorMessage';
import { createFakeAcpRuntimeBackend } from '@/testkit/backends/acpRuntimeBackend';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import type { SessionTurnMutationV1 } from '@/api/session/mutations/sessionMutationTypes';
import { createSessionProviderInputConsumer } from './sessionInput/SessionProviderInputConsumer';
import { createPermissionModeQueueState } from './createPermissionModeQueueState';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/createProviderEnforcedPermissionHandler';
import { createTurnAssistantPreviewTracker } from './turnAssistantPreviewTracker';
import { resolveReadyNotificationAssistantText } from './readyNotificationAssistantText';
import { createTurnAssistantTextSnapshotStore } from '@/api/session/turnAssistantTextSnapshot';
import { configuration } from '@/configuration';

type PromptLoopMetadata = Metadata & {
  replaySeedV1?: any;
  forkV1?: any;
};

function createPromptLoopSession() {
  return createMutableApiSessionClientFixture<PromptLoopMetadata>();
}

function createPromptLoopMetadata(overrides: Partial<PromptLoopMetadata> = {}): PromptLoopMetadata {
  return {
    ...createTestMetadata(overrides as Partial<Metadata>),
    ...overrides,
  };
}

function createModeQueue() {
  return new MessageQueue2<{ permissionMode: any; appendSystemPrompt?: string | null }, PermissionModeQueuedPrompt>(
    (mode) => mode.permissionMode,
    {
      batcher: (messages) => combinePermissionModeQueuedPrompts(messages),
    },
  );
}

function createRuntime() {
  return {
    beginTurn: vi.fn(),
    startOrLoad: vi.fn(async () => {}),
    sendPrompt: vi.fn<(message: string) => Promise<void>>(async () => {}),
    sendPromptWithMeta: undefined as any,
    compactContext: undefined as undefined | ((command: string) => Promise<void>),
    flushTurn: vi.fn(),
    reset: vi.fn(async () => {}),
    getSessionId: vi.fn(() => 'resume-from-runtime'),
    shouldResumeAfterPermissionModeChange: vi.fn(() => true),
  };
}

async function waitForPromptLoopTick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('runPermissionModePromptLoop', () => {
  it.each(['host answer', ''])('keeps host ready text scoped when a successor is already active (host text: %s)', async (hostText) => {
    const tracker = createTurnAssistantPreviewTracker();
    const snapshots = createTurnAssistantTextSnapshotStore({ maxTextChars: configuration.readyNotificationAssistantTextMaxChars });
    const session = createMutableApiSessionClientFixture({ overrides: {
      beginTurnAssistantTextSnapshot: (params) => snapshots.beginTurn(params),
      getTurnAssistantTextSnapshot: (params) => snapshots.getForTurn(params),
      sendAgentMessageEphemeral: (_provider, body) => {
        if (body.type === 'message') snapshots.observe({ text: body.message, source: 'ephemeral' });
        return { accepted: true, epoch: 0 };
      },
    } });
    const backend = createFakeAcpRuntimeBackend({ sendPrompt: async () => {
      backend.emit({ type: 'status', status: 'running' });
      if (hostText) backend.emit({ type: 'model-output', fullText: hostText, fullTextScope: 'segment' });
      backend.emit({ type: 'status', status: 'idle', turnFinished: true });
      backend.emit({ type: 'status', status: 'running' });
      backend.emit({ type: 'model-output', fullText: 'successor answer', fullTextScope: 'segment' });
      await expect.poll(() => tracker.getPreview()).toBe('successor answer');
    } });
    const permissionHandler = createProviderEnforcedPermissionHandler({ session, logPrefix: '[ready-test]' });
    const runtime = createAcpRuntime({
      provider: 'pi', directory: '/tmp', session, messageBuffer: new MessageBuffer(), mcpServers: {},
      permissionHandler, turnAssistantPreviewTracker: tracker, onThinkingChange: () => {}, ensureBackend: async () => backend,
    });
    const queue = createModeQueue();
    queue.push({ text: 'host prompt', localId: 'ready-host' }, { permissionMode: 'default' });
    let shouldExit = false;
    let readyText: string | null = null;
    try {
      await runPermissionModePromptLoop({
        providerName: 'Pi', agentMessageType: 'pi', explicitPermissionMode: undefined,
        session, messageQueue: queue, permissionHandler, runtime,
        createOverrideSynchronizer: (isStarted) => createRuntimeOverrideSynchronizers({ session, runtime, isStarted }),
        messageBuffer: new MessageBuffer(), shouldExit: () => shouldExit,
        getAbortSignal: () => new AbortController().signal, keepAlive: () => {}, setThinking: () => {},
        sendReady: (context) => {
          readyText = resolveReadyNotificationAssistantText({
            turnResult: context?.turnResult,
            explicitAssistantText: tracker.getPreview(), session,
            turnToken: context?.turnToken, startSeqExclusive: context?.startSeqExclusive,
          });
          shouldExit = true;
        },
        currentPermissionModeUpdatedAt: 0, setCurrentPermissionMode: () => {}, setCurrentPermissionModeUpdatedAt: () => {},
        formatPromptErrorMessage: formatProviderPromptErrorMessage,
      });
      expect(readyText).toBe(hostText || null);
    } finally {
      backend.emit({ type: 'status', status: 'idle' });
      await runtime.flushTurn();
    }
  });

  it('restores saved permission intent before eager native attachment even when its timestamp was already read', async () => {
    const session = createMutableApiSessionClientFixture<PromptLoopMetadata>({ overrides: { onUserMessage: () => undefined } });
    session.__setMetadata(createPromptLoopMetadata({ permissionMode: 'read-only', permissionModeUpdatedAt: 77 }));
    const state = createPermissionModeQueueState({ session, initialPermissionMode: 'yolo' });
    const observedPermissions: Array<string | undefined> = [];
    let shouldExit = false;
    const permissionHandler = createProviderEnforcedPermissionHandler({ session, logPrefix: '[PermissionStartupTest]' });
    permissionHandler.setPermissionMode('yolo');
    expect(permissionHandler.getImmediateDecision('before-start', 'Edit', {})).toMatchObject({ decision: 'approved' });
    const runtime = {
      ...createRuntime(),
      getSessionId: () => 'existing-native-session',
      startOrLoad: async () => {
        observedPermissions.push(state.getCurrentPermissionMode());
        expect(permissionHandler.getImmediateDecision('after-start', 'Edit', {})).toBeNull();
      },
      setSessionMode: async () => undefined,
      setSessionModel: async () => undefined,
      setSessionConfigOption: async () => undefined,
    };
    await runPermissionModePromptLoop({
      providerName: 'Test Provider', agentMessageType: 'qwen', explicitPermissionMode: undefined,
      session, messageQueue: state.messageQueue, permissionHandler, runtime,
      createOverrideSynchronizer: (isStarted) => createRuntimeOverrideSynchronizers({ session, runtime, isStarted }),
      messageBuffer: new MessageBuffer(), shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => undefined, setThinking: () => undefined, sendReady: () => undefined,
      currentPermissionModeUpdatedAt: state.getCurrentPermissionModeUpdatedAt(),
      setCurrentPermissionMode: state.setCurrentPermissionMode,
      setCurrentPermissionModeUpdatedAt: state.setCurrentPermissionModeUpdatedAt,
      initialResumeId: 'existing-native-session', strictInitialResume: true, startRuntimeBeforeFirstPrompt: true,
      onAfterStart: () => { shouldExit = true; },
      formatPromptErrorMessage: String,
    });
    expect(observedPermissions).toEqual(['read-only']);
    expect(state.getCurrentPermissionModeUpdatedAt()).toBe(77);
  });

  it('applies replay seed exactly once to the first real user prompt', async () => {
    const session = createPromptLoopSession();
    session.__setMetadata({
      ...createPromptLoopMetadata({
        permissionMode: 'default',
        permissionModeUpdatedAt: 0,
      }),
      replaySeedV1: {
        v: 1,
        seedText: 'SEED',
        sourceSessionId: 'parent',
        sourceCutoffSeqInclusive: 3,
        createdAtMs: 123,
      },
    });
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({
      text: 'hello',
      localId: 'local-1',
    }, { permissionMode: 'default' }, { providerPromptMeta: { sessionWorkStateRequestV1: { refresh: true } } });

    let shouldExit = false;
    let readyCount = 0;
    const readySpy = vi.fn(() => {
      readyCount += 1;
      if (readyCount === 1) {
        queue.push({ text: 'second', localId: 'local-2' }, { permissionMode: 'default' });
        return;
      }
      shouldExit = true;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(1, 'SEED\n\nhello');
    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(2, 'second');

    const finalMetadata = session.__getMetadata();
    expect(finalMetadata?.replaySeedV1?.appliedToLocalId).toBe('local-1');
    expect(finalMetadata?.replaySeedV1?.seedText).toBe('');
  });

  it('starts runtime, sends prompt, and emits ready', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({
      text: 'hello',
      localId: 'local-1',
    }, { permissionMode: 'default' }, { providerPromptMeta: { sessionWorkStateRequestV1: { refresh: true } } });

    let shouldExit = false;
    const readySpy = vi.fn(() => {
      shouldExit = true;
    });
    const syncFromMetadata = vi.fn();
    const flushPendingAfterStart = vi.fn(async () => {});

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata, flushPendingAfterStart }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.startOrLoad).toHaveBeenCalledWith({});
    expect(runtime.sendPrompt).toHaveBeenCalledWith('hello');
    expect(readySpy).toHaveBeenCalledTimes(1);
    expect(flushPendingAfterStart.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(syncFromMetadata).toHaveBeenCalled();
    expect(permissionHandler.setPermissionMode).toHaveBeenCalled();
  });

  it('confirms queued user-message delivery only after the provider prompt send resolves', async () => {
    let resolveProviderSend!: () => void;
    const providerSend = new Promise<void>((resolve) => {
      resolveProviderSend = resolve;
    });
    const providerInputOutcomeObserver = vi.fn();
    const session = createMutableApiSessionClientFixture<PromptLoopMetadata>();
    const queue = createModeQueue();
    const runtime = createRuntime();
    runtime.sendPromptWithMeta = vi.fn(async () => {
      await providerSend;
    });
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push(
      { text: 'hello', localId: 'local-1' },
      { permissionMode: 'default' },
      { userMessageSeq: 7, userMessageLocalIds: ['local-1'] },
    );

    let shouldExit = false;
    const loopPromise = runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      providerInputOutcomeObserver,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    await vi.waitFor(() => {
      expect(runtime.sendPromptWithMeta).toHaveBeenCalledTimes(1);
    });
    expect(providerInputOutcomeObserver).not.toHaveBeenCalled();

    resolveProviderSend();
    await loopPromise;

    expect(providerInputOutcomeObserver).toHaveBeenCalledTimes(1);
    expect(providerInputOutcomeObserver).toHaveBeenCalledWith({ kind: 'accepted', localId: 'local-1' });
  });

  it('confirms ACP queued delivery after backend acceptance before response completion', async () => {
    let resolveResponseComplete!: (outcome?: { kind: 'completed'; stopReason: 'end_turn' }) => void;
    const responseComplete = new Promise<{ kind: 'completed'; stopReason: 'end_turn' } | undefined>((resolve) => {
      resolveResponseComplete = resolve;
    });
    const providerInputOutcomeObserver = vi.fn();
    const session = createMutableApiSessionClientFixture<PromptLoopMetadata>();
    const waitForResponseComplete = vi.fn(async () => await responseComplete);
    const backend = {
      ...createFakeAcpRuntimeBackend({
        sessionId: 'acp-acceptance-session',
        sendPrompt: vi.fn(async () => {}),
        waitForResponseComplete,
      }),
      sendPromptWithEvidence: vi.fn(async () => ({
        kind: 'exact_final_response' as const,
        response: { stopReason: 'end_turn' as const },
      })),
    };
    const runtime = createAcpRuntime({
      provider: 'opencode',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });
    const queue = createModeQueue();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push(
      { text: 'hello', localId: 'local-acp-accepted' },
      { permissionMode: 'default' },
      { userMessageSeq: 9, userMessageLocalIds: ['local-acp-accepted'] },
    );

    let shouldExit = false;
    const readySpy = vi.fn(() => {
      shouldExit = true;
    });
    const loopPromise = runPermissionModePromptLoop({
      providerName: 'OpenCode',
      agentMessageType: 'opencode',
      explicitPermissionMode: undefined,
      session,
      providerInputOutcomeObserver,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: formatProviderPromptErrorMessage,
    });

    try {
      await vi.waitFor(() => {
        expect(waitForResponseComplete).toHaveBeenCalledTimes(1);
      });
      await waitForPromptLoopTick();

      expect(providerInputOutcomeObserver).toHaveBeenCalledTimes(1);
      expect(providerInputOutcomeObserver).toHaveBeenCalledWith({
        kind: 'accepted', localId: 'local-acp-accepted',
      });
      expect(readySpy).not.toHaveBeenCalled();
    } finally {
      resolveResponseComplete({ kind: 'completed', stopReason: 'end_turn' });
      await loopPromise.catch(() => undefined);
      await runtime.reset();
    }

    await loopPromise;
    expect(readySpy).toHaveBeenCalledTimes(1);
  });

  it('reports provider-claimed pending delivery failure when runtime startup fails before provider send', async () => {
    const blockPendingMessageDelivery = vi.fn(async () => true);
    const providerInputOutcomeObserver = vi.fn();
    const sendAgentMessage = vi.fn();
    const session = createMutableApiSessionClientFixture<PromptLoopMetadata>({
      overrides: {
        blockPendingMessageDelivery,
        sendAgentMessage,
      } as Partial<ApiSessionClient>,
    });
    const queue = createModeQueue();
    const runtime = createRuntime();
    runtime.startOrLoad = vi.fn(async () => {
      throw new Error('OpenCode runtime exited before prompt dispatch');
    });
    runtime.sendPromptWithMeta = vi.fn(async () => {});
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push(
      { text: 'hello', localId: 'local-provider-claim' },
      { permissionMode: 'default' },
      { userMessageSeq: null, userMessageLocalIds: ['local-provider-claim'] },
    );

    let shouldExit = false;
    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'opencode',
      explicitPermissionMode: undefined,
      session,
      providerInputOutcomeObserver,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: formatProviderPromptErrorMessage,
    });

    expect(runtime.sendPromptWithMeta).not.toHaveBeenCalled();
    expect(providerInputOutcomeObserver).toHaveBeenCalledWith({
      kind: 'rejected_before_effect',
      localId: 'local-provider-claim',
      reason: 'runtime_disposed_before_delivery',
    });
    expect(blockPendingMessageDelivery).not.toHaveBeenCalled();
    expect(sendAgentMessage).toHaveBeenCalledWith('opencode', expect.objectContaining({
      type: 'message',
      message: expect.stringContaining('OpenCode runtime exited before prompt dispatch'),
    }));
  });

  it('waits for the queued user transcript row before sending the provider prompt', async () => {
    let resolveCommittedUserSeq!: (seq: number) => void;
    const committedUserSeq = new Promise<number>((resolve) => {
      resolveCommittedUserSeq = resolve;
    });
    const waitForCommittedUserMessageSeq = vi.fn(async () => committedUserSeq);
    const session = createMutableApiSessionClientFixture<PromptLoopMetadata>({
      overrides: {
        getCommittedUserMessageSeq: vi.fn(() => null),
        waitForCommittedUserMessageSeq,
      } as Partial<ApiSessionClient>,
    });
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-1' }, { permissionMode: 'default' });

    let shouldExit = false;
    const runPromise = runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    await waitForPromptLoopTick();

    expect(waitForCommittedUserMessageSeq).toHaveBeenCalledWith('local-1', expect.any(Object));
    expect(runtime.sendPrompt).not.toHaveBeenCalled();

    resolveCommittedUserSeq(7);
    await runPromise;

    expect(runtime.sendPrompt).toHaveBeenCalledWith('hello');
  });

  it('can eagerly start the runtime before the first prompt arrives', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    let shouldExit = false;
    const readySpy = vi.fn();
    const syncFromMetadata = vi.fn();
    const flushPendingAfterStart = vi.fn(async () => {});
    const onAfterStart = vi.fn(async () => {
      shouldExit = true;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata, flushPendingAfterStart }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      onAfterStart,
      startRuntimeBeforeFirstPrompt: true,
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.startOrLoad).toHaveBeenCalledTimes(1);
    expect(runtime.startOrLoad).toHaveBeenCalledWith({});
    expect(syncFromMetadata).toHaveBeenCalledTimes(3);
    expect(flushPendingAfterStart).toHaveBeenCalledTimes(2);
    const startupOrder = [
      syncFromMetadata.mock.invocationCallOrder[0]!,
      syncFromMetadata.mock.invocationCallOrder[1]!,
      runtime.startOrLoad.mock.invocationCallOrder[0]!,
      flushPendingAfterStart.mock.invocationCallOrder[0]!,
      syncFromMetadata.mock.invocationCallOrder[2]!,
      flushPendingAfterStart.mock.invocationCallOrder[1]!,
      onAfterStart.mock.invocationCallOrder[0]!,
    ];
    expect(startupOrder).toEqual([...startupOrder].sort((a, b) => a - b));
    expect(onAfterStart).toHaveBeenCalledTimes(1);
    expect(runtime.sendPrompt).not.toHaveBeenCalled();
    expect(readySpy).not.toHaveBeenCalled();
  });

  it('preserves the fresh-session system prompt when eager startup happens before the first prompt', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    let shouldExit = false;
    const readySpy = vi.fn(() => {
      if (runtime.sendPrompt.mock.calls.length === 0) return;
      shouldExit = true;
    });
    const onAfterStart = vi.fn(async () => {
      queue.push(
        { text: 'hello', localId: 'local-eager-1' },
        { permissionMode: 'default', appendSystemPrompt: 'APPEND' } as any,
      );
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue as any,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      onAfterStart,
      startRuntimeBeforeFirstPrompt: true,
      resolveFreshSessionSystemPrompt: async ({ baseOverride }) => baseOverride === undefined ? 'FALLBACK' : baseOverride ?? '',
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.startOrLoad).toHaveBeenCalledTimes(1);
    expect(runtime.sendPrompt).toHaveBeenCalledWith('APPEND\n\nhello');
  });

  it('uses sendPromptWithMeta when provided by the runtime', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime() as any;
    runtime.sendPromptWithMeta = vi.fn(async () => {});
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({
      text: 'hello',
      localId: 'local-1',
    }, { permissionMode: 'default' }, { providerPromptMeta: { sessionWorkStateRequestV1: { refresh: true } } });

    let shouldExit = false;
    const readySpy = vi.fn(() => {
      shouldExit = true;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.sendPromptWithMeta).toHaveBeenCalledWith({
      text: 'hello',
      localId: 'local-1',
      meta: { sessionWorkStateRequestV1: { refresh: true } },
      onProviderPromptAccepted: expect.any(Function),
    });
    expect(runtime.sendPrompt).not.toHaveBeenCalled();
  });

  it('formats object-shaped prompt errors without leaking [object Object] into the transcript', async () => {
    const session = createPromptLoopSession();
    const sendAgentMessageSpy = vi.spyOn(session, 'sendAgentMessage');
    const queue = createModeQueue();
    const runtime = createRuntime();
    runtime.sendPrompt = vi.fn(async () => {
      throw {
        code: -32603,
        message: 'Internal error',
        data: 'Prompt already in progress',
      };
    });
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-object-error' }, { permissionMode: 'default' });

    let shouldExit = false;
    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: formatProviderPromptErrorMessage,
    });

    expect(sendAgentMessageSpy).toHaveBeenCalledWith('qwen', {
      type: 'message',
      message: expect.stringContaining('"message": "Internal error"'),
    });
    const sentMessages = sendAgentMessageSpy.mock.calls.map((call) =>
      'message' in call[1] ? call[1].message ?? '' : '',
    );
    expect(sentMessages.join('\n')).not.toContain('[object Object]');
  });

  it('does not surface abort-like prompt failures as agent messages', async () => {
    const session = createPromptLoopSession();
    const sendAgentMessageSpy = vi.spyOn(session, 'sendAgentMessage');
    const queue = createModeQueue();
    const runtime = createRuntime() as any;
    runtime.sendPromptWithMeta = vi.fn(async () => {
      throw new Error('OpenCode session aborted');
    });
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-abort-error' }, { permissionMode: 'default' });

    let shouldExit = false;
    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'opencode',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: formatProviderPromptErrorMessage,
    });

    expect(sendAgentMessageSpy).not.toHaveBeenCalledWith('opencode', expect.objectContaining({
      type: 'message',
    }));
  });

  it('does not turn runtime-handled provider status errors into assistant transcript messages', async () => {
    const session = createPromptLoopSession();
    const sentMessages: unknown[] = [];
    vi.spyOn(session, 'sendAgentMessage').mockImplementation((_provider, body) => {
      sentMessages.push(body);
    });

    let backend!: ReturnType<typeof createFakeAcpRuntimeBackend>;
    backend = createFakeAcpRuntimeBackend({
      sessionId: 'pi-session-status-error',
      sendPrompt: async () => {
        backend.emit({ type: 'status', status: 'error', detail: 'Model not found.' } satisfies AgentMessage);
      },
      waitForResponseComplete: async () => {
        throw new Error('Model not found.');
      },
    });

    const queue = createModeQueue();
    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });
    // This prompt-loop slice exercises only permission-mode synchronization hooks.
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as unknown as Parameters<typeof runPermissionModePromptLoop>[0]['permissionHandler'];

    queue.push({ text: 'hello', localId: 'local-status-error' }, { permissionMode: 'default' });

    let shouldExit = false;
    await runPermissionModePromptLoop({
      providerName: 'Pi',
      agentMessageType: 'pi',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: formatProviderPromptErrorMessage,
    });

    const assistantText = sentMessages
      .filter((message): message is { type: 'message'; message: string } => {
        if (!message || typeof message !== 'object') return false;
        const record = message as { type?: unknown; message?: unknown };
        return record.type === 'message' && typeof record.message === 'string';
      })
      .map((message) => message.message)
      .join('\n');
    expect(assistantText).not.toContain('Model not found');
    await expect.poll(() => sentMessages.some((message) => {
      if (!message || typeof message !== 'object') return false;
      return (message as { type?: unknown }).type === 'turn_failed';
    })).toBe(true);
  });

  it('surfaces caught ACP prompt errors as a failed turn and does not flush task_complete', async () => {
    const session = createPromptLoopSession();
    const sentMessages: unknown[] = [];
    const mutations: SessionTurnMutationV1[] = [];
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'happy-session-prompt-error',
      createId: () => 'turn-1',
      now: () => 123,
      enqueueSessionTurn: async (mutation) => {
        mutations.push(mutation);
      },
    });
    vi.spyOn(session, 'sendAgentMessage').mockImplementation((_provider, body) => {
      sentMessages.push(body);
    });
    (session as typeof session & { sessionTurnLifecycle: typeof sessionTurnLifecycle }).sessionTurnLifecycle =
      sessionTurnLifecycle;

    const backend = createFakeAcpRuntimeBackend({
      sessionId: 'pi-session-prompt-error',
      sendPrompt: async () => {
        throw new Error('PiRpcCommandResponseTimeoutError: Timed out waiting for Pi RPC response (get_state)');
      },
    });

    const queue = createModeQueue();
    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as unknown as Parameters<typeof runPermissionModePromptLoop>[0]['permissionHandler'];

    queue.push({ text: 'hello', localId: 'local-prompt-error' }, { permissionMode: 'default' });

    let shouldExit = false;
    await runPermissionModePromptLoop({
      providerName: 'Pi',
      agentMessageType: 'pi',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: formatProviderPromptErrorMessage,
    });

    expect(sentMessages.some((message) => {
      return Boolean(message && typeof message === 'object' && (message as { type?: unknown }).type === 'task_complete');
    })).toBe(false);
    expect(sentMessages.some((message) => {
      if (!message || typeof message !== 'object') return false;
      const record = message as { type?: unknown; message?: unknown };
      return record.type === 'message' && typeof record.message === 'string'
        && record.message.includes('PiRpcCommandResponseTimeoutError');
    })).toBe(false);
    expect(sentMessages).toContainEqual(expect.objectContaining({
      type: 'turn_failed',
      id: 'session-turn:turn-1',
    }));
    expect(mutations).toEqual([
      expect.objectContaining({
        action: 'begin',
        turnId: 'session-turn:turn-1',
        provider: 'pi',
      }),
      expect.objectContaining({
        action: 'fail',
        turnId: 'session-turn:turn-1',
        provider: 'pi',
        issue: expect.objectContaining({
          code: 'provider_session_error',
          source: 'provider_session_error',
          status: 'failed',
        }),
      }),
    ]);
  });

  it('refreshes the session snapshot and re-syncs metadata overrides before sending the next queued prompt when queue delivery wins the race', async () => {
    const session = createPromptLoopSession();
    const initialMetadata = createPromptLoopMetadata({
      permissionMode: 'default',
      permissionModeUpdatedAt: 0,
    });
    let serverMetadata: PromptLoopMetadata = initialMetadata;
    session.__setMetadata(initialMetadata);
    const refreshSessionSnapshotSpy = vi.fn(async () => {
      session.__setMetadata(serverMetadata);
    });
    session.refreshSessionSnapshotFromServerBestEffort = refreshSessionSnapshotSpy;

    const queue = createModeQueue();
    const runtime = createRuntime() as any;
    const promptSnapshots: Array<{ modeId: string | null; modelId: string | null }> = [];
    let selectedModeId: string | null = null;
    let selectedModelId: string | null = null;
    runtime.sendPromptWithMeta = vi.fn(async () => {
      promptSnapshots.push({ modeId: selectedModeId, modelId: selectedModelId });
    });

    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'first', localId: 'local-1' }, { permissionMode: 'default' });

    let shouldExit = false;
    let readyCount = 0;
    const readySpy = vi.fn(() => {
      readyCount += 1;
      if (readyCount === 1) {
        serverMetadata = createPromptLoopMetadata({
          permissionMode: 'default',
          permissionModeUpdatedAt: 0,
          acpSessionModeOverrideV1: { v: 1, updatedAt: 10, modeId: 'plan' },
          modelOverrideV1: { v: 1, updatedAt: 11, modelId: 'openai/gpt-5.2' },
        });
        queue.push({ text: 'second', localId: 'local-2' }, { permissionMode: 'default' });
        return;
      }
      shouldExit = true;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: (isStarted) =>
        createRuntimeOverrideSynchronizers({
          session,
          runtime: {
            setSessionMode: async (modeId: string) => {
              await new Promise((resolve) => setTimeout(resolve, 0));
              selectedModeId = modeId;
            },
            setSessionModel: async (modelId: string) => {
              await new Promise((resolve) => setTimeout(resolve, 0));
              selectedModelId = modelId;
            },
            setSessionConfigOption: async () => {},
          },
          isStarted,
        }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(promptSnapshots).toEqual([
      { modeId: null, modelId: null },
      { modeId: 'plan', modelId: 'openai/gpt-5.2' },
    ]);
    expect(refreshSessionSnapshotSpy.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('applies overrides discovered by the post-start snapshot refresh before the first prompt', async () => {
    const session = createPromptLoopSession();
    const initialMetadata = createPromptLoopMetadata({
      permissionMode: 'default',
      permissionModeUpdatedAt: 0,
    });
    const serverMetadata = createPromptLoopMetadata({
      permissionMode: 'default',
      permissionModeUpdatedAt: 0,
      modelOverrideV1: { v: 1, updatedAt: 11, modelId: 'openai/gpt-5.2' },
    });
    session.__setMetadata(initialMetadata);
    let refreshCount = 0;
    session.refreshSessionSnapshotFromServerBestEffort = vi.fn(async () => {
      refreshCount += 1;
      if (refreshCount >= 2) {
        session.__setMetadata(serverMetadata);
      }
    });

    const queue = createModeQueue();
    const runtime = createRuntime() as any;
    const promptSnapshots: string[] = [];
    let selectedModelId: string | null = null;
    runtime.sendPromptWithMeta = vi.fn(async () => {
      promptSnapshots.push(selectedModelId ?? '');
    });

    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'first', localId: 'local-1' }, { permissionMode: 'default' });

    let shouldExit = false;
    const readySpy = vi.fn(() => {
      shouldExit = true;
    });
    let resolveModelApply = (): void => {
      throw new Error('Expected model apply to be waiting');
    };
    const modelApplyStarted = { value: false };
    const loopPromise = runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: (isStarted) =>
        createRuntimeOverrideSynchronizers({
          session,
          runtime: {
            setSessionMode: async () => {},
            setSessionModel: async (modelId: string) => {
              modelApplyStarted.value = true;
              await new Promise<void>((resolve) => {
                resolveModelApply = resolve;
              });
              selectedModelId = modelId;
            },
            setSessionConfigOption: async () => {},
          },
          isStarted,
        }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    for (let index = 0; index < 10 && !modelApplyStarted.value; index += 1) {
      await waitForPromptLoopTick();
    }

    expect(modelApplyStarted.value).toBe(true);
    await waitForPromptLoopTick();
    expect(runtime.sendPromptWithMeta).not.toHaveBeenCalled();

    resolveModelApply();
    await loopPromise;

    expect(promptSnapshots).toEqual(['openai/gpt-5.2']);
  });

  it('refreshes the session snapshot and applies metadata overrides while idle even without a new queued prompt', async () => {
    const session = createPromptLoopSession();
    const initialMetadata = createPromptLoopMetadata({
      permissionMode: 'default',
      permissionModeUpdatedAt: 0,
    });
    let serverMetadata: PromptLoopMetadata = initialMetadata;
    session.__setMetadata(initialMetadata);
    session.refreshSessionSnapshotFromServerBestEffort = vi.fn(async () => {
      session.__setMetadata(serverMetadata);
    });

    const metadataWakeRef: { current: ((value: boolean) => void) | null } = { current: null };
    session.waitForPendingEligibilityUpdate = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          metadataWakeRef.current = resolve;
        }),
    );

    const queue = createModeQueue();
    const runtime = createRuntime() as any;
    runtime.sendPromptWithMeta = vi.fn(async () => {});

    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'first', localId: 'local-1' }, { permissionMode: 'default' });

    const abortController = new AbortController();
    let shouldExit = false;
    let appliedModeId: string | null = null;
    let appliedModelId: string | null = null;
    let readyCount = 0;
    const readySpy = vi.fn(() => {
      readyCount += 1;
      if (readyCount !== 1) return;
      serverMetadata = createPromptLoopMetadata({
        permissionMode: 'default',
        permissionModeUpdatedAt: 0,
        acpSessionModeOverrideV1: { v: 1, updatedAt: 10, modeId: 'plan' },
        modelOverrideV1: { v: 1, updatedAt: 11, modelId: 'openai/gpt-5.2' },
      });
    });

    const appliedPromise = new Promise<void>((resolve) => {
      const maybeResolve = () => {
        if (appliedModeId !== 'plan' || appliedModelId !== 'openai/gpt-5.2') return;
        shouldExit = true;
        abortController.abort();
        resolve();
      };

      runtime.__setAppliedMode = (modeId: string) => {
        appliedModeId = modeId;
        maybeResolve();
      };
      runtime.__setAppliedModel = (modelId: string) => {
        appliedModelId = modelId;
        maybeResolve();
      };
    });

    const loopPromise = runPermissionModePromptLoop({
        providerName: 'Test Provider',
        agentMessageType: 'qwen',
        explicitPermissionMode: undefined,
        session,
        messageQueue: queue,
        // Match the standard runner: reuse its input consumer rather than letting the wrapper construct one.
        inputConsumer: createSessionProviderInputConsumer({ messageQueue: queue, session }),
        permissionHandler,
        runtime,
        createOverrideSynchronizer: (isStarted) =>
          createRuntimeOverrideSynchronizers({
            session,
            runtime: {
              setSessionMode: async (modeId: string) => {
                await new Promise((resolve) => setTimeout(resolve, 0));
                runtime.__setAppliedMode(modeId);
              },
              setSessionModel: async (modelId: string) => {
                await new Promise((resolve) => setTimeout(resolve, 0));
                runtime.__setAppliedModel(modelId);
              },
              setSessionConfigOption: async () => {},
            },
            isStarted,
          }),
        messageBuffer,
        shouldExit: () => shouldExit,
        getAbortSignal: () => abortController.signal,
        keepAlive: () => {},
        setThinking: () => {},
        sendReady: readySpy,
        currentPermissionModeUpdatedAt: 0,
        setCurrentPermissionMode: () => {},
        setCurrentPermissionModeUpdatedAt: () => {},
        formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
      });

    for (let index = 0; index < 10 && !metadataWakeRef.current; index += 1) {
      await waitForPromptLoopTick();
    }
    const wake = metadataWakeRef.current;
    if (!wake) {
      throw new Error('Expected metadata waiter to be registered');
    }
    wake(true);

    await Promise.race([loopPromise, appliedPromise]);

    expect(runtime.sendPromptWithMeta).toHaveBeenCalledTimes(1);
    expect(appliedModeId).toBe('plan');
    expect(appliedModelId).toBe('openai/gpt-5.2');
    expect(session.refreshSessionSnapshotFromServerBestEffort).toHaveBeenCalled();
  });

  it('does not refresh the session snapshot twice for the same queued prompt boundary after runtime startup', async () => {
    const session = createPromptLoopSession();
    session.__setMetadata(createPromptLoopMetadata({
      permissionMode: 'default',
      permissionModeUpdatedAt: 0,
    }));
    const refreshSessionSnapshotSpy = vi.fn(async () => {});
    session.refreshSessionSnapshotFromServerBestEffort = refreshSessionSnapshotSpy;

    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'first', localId: 'local-1' }, { permissionMode: 'default' });

    let shouldExit = false;
    let readyCount = 0;
    const readySpy = vi.fn(() => {
      readyCount += 1;
      if (readyCount === 1) {
        refreshSessionSnapshotSpy.mockClear();
        queue.push({ text: 'second', localId: 'local-2' }, { permissionMode: 'default' });
        return;
      }
      shouldExit = true;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: (isStarted) =>
        createRuntimeOverrideSynchronizers({
          session,
          runtime: {
            setSessionMode: async () => {},
            setSessionModel: async () => {},
            setSessionConfigOption: async () => {},
          },
          isStarted,
        }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.sendPrompt).toHaveBeenCalledTimes(2);
    expect(refreshSessionSnapshotSpy).toHaveBeenCalledTimes(1);
  });

  it('applies socket-updated metadata overrides that arrived during the turn before waiting again', async () => {
    const session = createPromptLoopSession();
    const initialMetadata = createPromptLoopMetadata({
      permissionMode: 'default',
      permissionModeUpdatedAt: 0,
    });
    session.__setMetadata(initialMetadata);
    session.refreshSessionSnapshotFromServerBestEffort = vi.fn(async () => {});
    session.waitForMetadataUpdate = vi.fn(async () => false);

    const queue = createModeQueue();
    const runtime = createRuntime() as any;
    let resolvePromptSend: (() => void) | undefined;
    const promptStarted = new Promise<void>((resolve) => {
      runtime.sendPromptWithMeta = vi.fn(
        () =>
          new Promise<void>((sendResolve) => {
            resolvePromptSend = sendResolve;
            resolve();
          }),
      );
    });

    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'first', localId: 'local-1' }, { permissionMode: 'default' });

    const abortController = new AbortController();
    let shouldExit = false;
    let appliedModeId: string | null = null;
    let appliedModelId: string | null = null;
    const readySpy = vi.fn();

    const appliedPromise = new Promise<void>((resolve) => {
      const maybeResolve = () => {
        if (appliedModeId !== 'plan' || appliedModelId !== 'openai/gpt-5.2') return;
        shouldExit = true;
        abortController.abort();
        resolve();
      };

      runtime.__setAppliedMode = (modeId: string) => {
        appliedModeId = modeId;
        maybeResolve();
      };
      runtime.__setAppliedModel = (modelId: string) => {
        appliedModelId = modelId;
        maybeResolve();
      };
    });

    const loopPromise = runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: (isStarted) =>
        createRuntimeOverrideSynchronizers({
          session,
          runtime: {
            setSessionMode: async (modeId: string) => {
              await new Promise((resolve) => setTimeout(resolve, 0));
              runtime.__setAppliedMode(modeId);
            },
            setSessionModel: async (modelId: string) => {
              await new Promise((resolve) => setTimeout(resolve, 0));
              runtime.__setAppliedModel(modelId);
            },
            setSessionConfigOption: async () => {},
          },
          isStarted,
        }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => abortController.signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    await promptStarted;
    session.__setMetadata(createPromptLoopMetadata({
      permissionMode: 'default',
      permissionModeUpdatedAt: 0,
      acpSessionModeOverrideV1: { v: 1, updatedAt: 10, modeId: 'plan' },
      modelOverrideV1: { v: 1, updatedAt: 11, modelId: 'openai/gpt-5.2' },
    }));
    const releasePromptSend = resolvePromptSend;
    if (!releasePromptSend) {
      throw new Error('Expected prompt send to be waiting');
    }
    releasePromptSend();

    await appliedPromise;
    await loopPromise;

    expect(runtime.sendPromptWithMeta).toHaveBeenCalledTimes(1);
    expect(appliedModeId).toBe('plan');
    expect(appliedModelId).toBe('openai/gpt-5.2');
    expect(session.refreshSessionSnapshotFromServerBestEffort).toHaveBeenCalled();
  });

  it('prepends appendSystemPrompt on the first fresh-session prompt only', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-1' }, { permissionMode: 'default', appendSystemPrompt: 'APPEND' } as any);

    let shouldExit = false;
    let readyCount = 0;
    const readySpy = vi.fn(() => {
      readyCount += 1;
      if (readyCount === 1) {
        queue.push({ text: 'second', localId: 'local-2' }, { permissionMode: 'default', appendSystemPrompt: 'APPEND' } as any);
        return;
      }
      shouldExit = true;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue as any,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      resolveFreshSessionSystemPrompt: async ({ baseOverride }) => baseOverride === undefined ? 'FALLBACK' : baseOverride ?? '',
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(1, 'APPEND\n\nhello');
    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(2, 'second');
  });

  it('does not prepend appendSystemPrompt when resuming an existing provider session', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-1' }, { permissionMode: 'default', appendSystemPrompt: 'APPEND' } as any);

    let shouldExit = false;
    const readySpy = vi.fn(() => {
      shouldExit = true;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue as any,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      initialResumeId: 'resume-1',
      resolveFreshSessionSystemPrompt: async ({ baseOverride }) => baseOverride === undefined ? 'FALLBACK' : baseOverride ?? '',
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.startOrLoad).toHaveBeenCalledWith({ resumeId: 'resume-1', importHistory: false });
    expect(runtime.sendPrompt).toHaveBeenCalledWith('hello');
  });

  it('handles /clear by resetting runtime and skipping prompt send', async () => {
    const session = createPromptLoopSession();
    const updateMetadataSpy = vi.spyOn(session, 'updateMetadata');
    session.__setMetadata({
      ...createPromptLoopMetadata({
        permissionMode: 'default',
        permissionModeUpdatedAt: 0,
      }),
      replaySeedV1: {
        v: 1,
        seedText: 'SEED',
        sourceSessionId: 'parent',
        sourceCutoffSeqInclusive: 3,
        createdAtMs: 123,
      },
    });
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: '/clear', localId: 'local-2' }, { permissionMode: 'default' });

    let shouldExit = false;
    const readySpy = vi.fn(() => {
      shouldExit = true;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.reset).toHaveBeenCalledTimes(1);
    expect(runtime.startOrLoad).not.toHaveBeenCalled();
    expect(runtime.sendPrompt).not.toHaveBeenCalled();
    expect(permissionHandler.reset).toHaveBeenCalledTimes(1);
    expect(readySpy).toHaveBeenCalledTimes(1);
    expect(messageBuffer.getMessages().some((m) => m.content === 'Session reset.')).toBe(true);
    expect(updateMetadataSpy).not.toHaveBeenCalled();
  });

  // A runtime whose provider process is the user's own terminal (Pi's native TUI) cannot be reset:
  // a reset would re-adopt the same live session and only pretend to start fresh.
  it('refuses /clear with a notice instead of resetting a runtime that cannot be reset', async () => {
    const notices: string[] = [];
    const session = createMutableApiSessionClientFixture({ overrides: {
      sendAgentMessage: (_provider, body) => {
        if (body.type === 'message') notices.push(body.message);
      },
    } });
    const queue = createModeQueue();
    const runtime = createRuntime();
    const permissionHandler = { setPermissionMode: vi.fn(), reset: vi.fn() } as any;
    queue.push({ text: '/clear', localId: 'local-clear' }, { permissionMode: 'default' });
    let shouldExit = false;
    const readySpy = vi.fn(() => { shouldExit = true; });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
      describeUnavailableRuntimeReset: (cause) => `cannot reset (${cause})`,
    });

    expect(runtime.reset).not.toHaveBeenCalled();
    expect(runtime.sendPrompt).not.toHaveBeenCalled();
    expect(notices).toEqual(['cannot reset (clear)']);
    expect(readySpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    { scenario: 'opening the prompt', text: '/logout' },
    // agy runs a known command found anywhere in a prompt, so this would sign it out too.
    { scenario: 'inside the prompt', text: 'why did my /logout fail?' },
  ])("answers the agent's own sign-in command $scenario with a notice instead of sending it", async ({ text }) => {
    const notices: string[] = [];
    const session = createMutableApiSessionClientFixture({ overrides: {
      sendAgentMessage: (_provider, body) => {
        if (body.type === 'message') notices.push(body.message);
      },
    } });
    const queue = createModeQueue();
    const runtime = createRuntime();
    const permissionHandler = { setPermissionMode: vi.fn(), reset: vi.fn() } as any;
    queue.push({ text, localId: 'local-logout' }, { permissionMode: 'default' });
    let shouldExit = false;
    const readySpy = vi.fn(() => { shouldExit = true; });

    await runPermissionModePromptLoop({
      providerName: 'Antigravity',
      agentMessageType: 'agy',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.sendPrompt).not.toHaveBeenCalled();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('/logout');
    expect(readySpy).toHaveBeenCalledTimes(1);
  });

  it('keeps a runtime that cannot be reset when queue settings change, with one notice', async () => {
    const notices: string[] = [];
    const session = createMutableApiSessionClientFixture({ overrides: {
      sendAgentMessage: (_provider, body) => {
        if (body.type === 'message') notices.push(body.message);
      },
    } });
    const queue = createModeQueue();
    const runtime = createRuntime();
    const permissionHandler = { setPermissionMode: vi.fn(), reset: vi.fn() } as any;
    queue.push({ text: 'first', localId: 'local-first' }, { permissionMode: 'default' });
    queue.push({ text: 'second', localId: 'local-second' }, { permissionMode: 'read-only' });
    queue.push({ text: 'third', localId: 'local-third' }, { permissionMode: 'read-only' });
    let readyCount = 0;

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => readyCount >= 2,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => { readyCount += 1; },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
      describeUnavailableRuntimeReset: (cause) => `cannot reset (${cause})`,
    });

    expect(runtime.reset).not.toHaveBeenCalled();
    expect(runtime.startOrLoad).toHaveBeenCalledTimes(1);
    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(1, 'first');
    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(2, 'second\nthird');
    expect(notices).toEqual(['cannot reset (settings_change)']);
  });

  it.each(['refresh', 'during launch'] as const)('uses the effective permission mode when intent changes %s', async (phase) => {
    const initial = createPromptLoopMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 10 });
    const requested = createPromptLoopMetadata({ permissionMode: 'read-only', permissionModeUpdatedAt: 20 });
    let onUserMessage: Parameters<ApiSessionClient['onUserMessage']>[0] | undefined;
    const notices: string[] = [];
    const session = createMutableApiSessionClientFixture({ metadata: initial, overrides: {
      onUserMessage: (handler) => { onUserMessage = handler; },
      sendAgentMessage: (_provider, body) => {
        if (body.type === 'message') notices.push(body.message);
      },
    } });
    session.refreshSessionSnapshotFromServerBestEffort = async () => {
      if (phase === 'refresh') session.__setMetadata(requested);
    };
    const state = createPermissionModeQueueState({ session, initialPermissionMode: 'default' });
    const runtime = createRuntime();
    const permissionHandler = createProviderEnforcedPermissionHandler({ session, logPrefix: '[PermissionStartupTest]' });
    const setPermissionMode = vi.spyOn(permissionHandler, 'setPermissionMode');
    const expectedMode = phase === 'refresh' ? 'read-only' : 'default';
    const launchModes: Array<string | undefined> = [];
    runtime.startOrLoad.mockImplementation(async () => {
      launchModes.push(state.getCurrentPermissionMode());
      const message = {
        role: 'user', content: { type: 'text', text: 'web prompt' },
        localId: 'local-web', meta: { permissionMode: 'read-only' },
      } satisfies UserMessage;
      await onUserMessage?.(message);
      launchModes.push(state.getCurrentPermissionMode());
    });
    let ready = false;

    await runPermissionModePromptLoop({
      ...state,
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => ready,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => { ready = true; },
      getCurrentPermissionMode: () => state.getCurrentPermissionMode() ?? 'default',
      currentPermissionModeUpdatedAt: 10,
      formatPromptErrorMessage: String,
      startRuntimeBeforeFirstPrompt: true,
      describeUnavailableRuntimeReset: (cause) => `cannot reset (${cause})`,
    });

    expect(launchModes).toEqual([expectedMode, expectedMode]);
    expect(session.__getMetadata()?.permissionMode).toBe(expectedMode);
    expect(setPermissionMode).toHaveBeenLastCalledWith(expectedMode);
    expect(runtime.sendPrompt).toHaveBeenCalledWith('web prompt');
    expect(runtime.reset).not.toHaveBeenCalled();
    expect(notices).toEqual(phase === 'during launch' ? ['cannot reset (permission_change)'] : []);
  });

  it.each([['default', 'read-only'], ['read-only', 'default']] as const)(
    'keeps eager launch mode %s and reports a refused request for %s once',
    async (launchMode, requestedMode) => {
      const notices: string[] = [];
      const session = createMutableApiSessionClientFixture({ overrides: {
        onUserMessage: () => {},
        sendAgentMessage: (_provider, body) => {
          if (body.type === 'message') notices.push(body.message);
        },
      } });
      const { messageQueue: queue } = createPermissionModeQueueState({ session, initialPermissionMode: launchMode });
      session.__setMetadata(createPromptLoopMetadata({ permissionMode: launchMode, permissionModeUpdatedAt: 10 }));
      const runtime = createRuntime();
      const permissionHandler = { setPermissionMode: vi.fn(), reset: vi.fn() } as any;
      const modes = [
        { permissionMode: launchMode },
        { permissionMode: launchMode, appendSystemPrompt: 'Extra context' },
        { permissionMode: requestedMode, appendSystemPrompt: 'Extra context' },
        { permissionMode: requestedMode, appendSystemPrompt: 'Extra context' },
        { permissionMode: launchMode, appendSystemPrompt: 'Extra context' },
      ];
      let ready = 0;
      const noticesByPrompt: string[][] = [];
      const enqueue = () => queue.push({ text: `web prompt ${ready}`, localId: `local-${ready}` }, modes[ready]!);
      enqueue();
      const launchConfig = { getCurrentPermissionMode: () => launchMode };

      await runPermissionModePromptLoop({
        ...launchConfig,
        providerName: 'Test Provider',
        agentMessageType: 'qwen',
        explicitPermissionMode: launchMode,
        session,
        messageQueue: queue,
        permissionHandler,
        runtime,
        createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
        messageBuffer: new MessageBuffer(),
        shouldExit: () => ready === modes.length,
        getAbortSignal: () => new AbortController().signal,
        keepAlive: () => {},
        setThinking: () => {},
        sendReady: () => {
          noticesByPrompt.push([...notices]);
          if (++ready >= modes.length) return;
          session.__setMetadata(createPromptLoopMetadata({
            permissionMode: modes[ready]!.permissionMode,
            permissionModeUpdatedAt: 10 + ready,
          }));
          enqueue();
        },
        currentPermissionModeUpdatedAt: 10,
        setCurrentPermissionMode: () => {},
        setCurrentPermissionModeUpdatedAt: () => {},
        formatPromptErrorMessage: String,
        startRuntimeBeforeFirstPrompt: true,
        describeUnavailableRuntimeReset: (cause) => `cannot reset (${cause})`,
      });

      expect(noticesByPrompt[1]).toEqual(['cannot reset (settings_change)']);
      expect(notices).toEqual(['cannot reset (settings_change)', 'cannot reset (permission_change)']);
      expect(runtime.reset).not.toHaveBeenCalled();
      expect(runtime.sendPrompt).toHaveBeenCalledTimes(modes.length);
      expect(permissionHandler.setPermissionMode.mock.calls).toEqual([[launchMode]]);
    },
  );

  it('handles /compact through a runtime compaction hook without sending it as a normal prompt', async () => {
    const session = createPromptLoopSession();
    session.__setMetadata({
      ...createPromptLoopMetadata({
        permissionMode: 'default',
        permissionModeUpdatedAt: 0,
      }),
      replaySeedV1: {
        v: 1,
        seedText: 'SEED',
        sourceSessionId: 'parent',
        sourceCutoffSeqInclusive: 3,
        createdAtMs: 123,
      },
    });
    const queue = createModeQueue();
    const runtime = createRuntime();
    runtime.compactContext = vi.fn(async () => {});
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: '/compact keep latest task details', localId: 'local-compact' }, { permissionMode: 'default' });

    let shouldExit = false;
    const readySpy = vi.fn(() => {
      shouldExit = true;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.startOrLoad).toHaveBeenCalledTimes(1);
    expect(runtime.compactContext).toHaveBeenCalledWith('/compact keep latest task details');
    expect(runtime.sendPrompt).not.toHaveBeenCalled();
    expect(runtime.sendPromptWithMeta).toBeUndefined();
    expect(readySpy).toHaveBeenCalledTimes(1);
  });

  describe('the first message to a session opened before it', () => {
    async function runFirstMessage(openedIn: PermissionMode, options: { initialResumeId?: string; failSecondOpening?: boolean } = {}) {
      const session = createMutableApiSessionClientFixture<PromptLoopMetadata>({ overrides: { onUserMessage: () => undefined } });
      session.__setMetadata(createPromptLoopMetadata({ permissionMode: openedIn, permissionModeUpdatedAt: 1 }));
      const state = createPermissionModeQueueState({ session, initialPermissionMode: openedIn });
      let nativeMode: PermissionMode | null = null;
      let openings = 0;
      const runtime = Object.assign(createRuntime(), {
        // The provider takes the permission mode only when its session is opened.
        startOrLoad: vi.fn(async (_opts: { resumeId?: string; importHistory?: boolean }) => {
          openings += 1;
          if (options.failSecondOpening && openings === 2) throw new Error('The provider is away');
          nativeMode = state.getCurrentPermissionMode() ?? 'default';
          return {};
        }),
      });
      const sent: Array<{ text: string; nativeMode: PermissionMode | null }> = [];
      runtime.sendPrompt = vi.fn(async (text: string) => { sent.push({ text, nativeMode }); });
      let started = false;
      let ready = false;
      await runPermissionModePromptLoop({
        providerName: 'Test Provider', agentMessageType: 'opencode', explicitPermissionMode: undefined,
        session, messageQueue: state.messageQueue, permissionHandler: { setPermissionMode: vi.fn(), reset: vi.fn() } as any, runtime,
        ...(options.initialResumeId ? { initialResumeId: options.initialResumeId } : {}),
        createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
        messageBuffer: new MessageBuffer(), shouldExit: () => ready,
        getAbortSignal: () => new AbortController().signal, keepAlive: () => {}, setThinking: () => {},
        sendReady: () => { ready = true; },
        currentPermissionModeUpdatedAt: 1,
        getCurrentPermissionMode: () => state.getCurrentPermissionMode() ?? 'default',
        setCurrentPermissionMode: state.setCurrentPermissionMode,
        setCurrentPermissionModeUpdatedAt: state.setCurrentPermissionModeUpdatedAt,
        onAfterStart: async () => {
          if (started) return;
          started = true;
          state.setCurrentPermissionMode('default');
          state.messageQueue.push({ text: 'first', localId: 'first' }, { permissionMode: 'default', appendSystemPrompt: 'APPEND' });
        },
        startRuntimeBeforeFirstPrompt: true,
        resolveFreshSessionSystemPrompt: async ({ baseOverride }) => baseOverride ?? '',
        formatPromptErrorMessage: String,
      });
      return { runtime, sent };
    }

    it.each([
      { name: 'a new session opened in full access', openedIn: 'yolo', text: 'APPEND\n\nfirst', restarts: 1 },
      { name: 'a resumed session opened in full access', openedIn: 'yolo', initialResumeId: 'saved', text: 'first', restarts: 1 },
      { name: 'a new session when nothing was changed', openedIn: 'default', text: 'APPEND\n\nfirst', restarts: 0 },
    ] as const)('runs in its own permission mode: $name', async ({ openedIn, text, restarts, ...options }) => {
      const { runtime, sent } = await runFirstMessage(openedIn, options);

      expect(sent).toEqual([{ text, nativeMode: 'default' }]);
      expect(runtime.reset).toHaveBeenCalledTimes(restarts);
      if (restarts) expect(runtime.startOrLoad).toHaveBeenLastCalledWith({ resumeId: 'resume-from-runtime', importHistory: false });
    });

    it('runs in its own permission mode in a new session when the old one cannot be opened again', async () => {
      const { sent } = await runFirstMessage('yolo', { initialResumeId: 'saved', failSecondOpening: true });

      expect(sent).toEqual([{ text: 'APPEND\n\nfirst', nativeMode: 'default' }]);
    });

    it.each(['a changed permission mode', '/clear'])('keeps the chosen agent and effort after %s', async (cause) => {
      const session = createMutableApiSessionClientFixture<PromptLoopMetadata>({ overrides: { onUserMessage: () => undefined } });
      session.__setMetadata(createPromptLoopMetadata({
        permissionMode: 'yolo', permissionModeUpdatedAt: 1,
        acpSessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: 'plan' },
        acpConfigOptionOverridesV1: { v: 1, updatedAt: 2, overrides: { reasoning_effort: { updatedAt: 2, value: 'high' } } },
      }));
      const messageQueue = createModeQueue();
      // The provider gets agent and effort only with each prompt, from what the runtime remembers.
      let chosen: { agent?: string; effort?: unknown } = {};
      const sent: Array<Readonly<{ text: string; agent?: string; effort?: unknown }>> = [];
      const runtime = Object.assign(createRuntime(), {
        reset: vi.fn(async () => { chosen = {}; }),
        sendPrompt: vi.fn(async (text: string) => { sent.push({ text, ...chosen }); }),
        setSessionMode: async (agent: string) => { chosen.agent = agent; },
        setSessionModel: async () => {},
        setSessionConfigOption: async (_id: string, effort: unknown) => { chosen.effort = effort; },
      });
      let pushed = false;
      await runPermissionModePromptLoop({
        providerName: 'Test Provider', agentMessageType: 'opencode', explicitPermissionMode: undefined,
        session, messageQueue, permissionHandler: { setPermissionMode: vi.fn(), reset: vi.fn() } as any, runtime,
        createOverrideSynchronizer: (isStarted) => createRuntimeOverrideSynchronizers({ session, runtime, isStarted }),
        messageBuffer: new MessageBuffer(), shouldExit: () => sent.length === 1,
        getAbortSignal: () => new AbortController().signal, keepAlive: () => {}, setThinking: () => {}, sendReady: () => {},
        currentPermissionModeUpdatedAt: 1,
        getCurrentPermissionMode: () => 'yolo',
        setCurrentPermissionMode: () => {}, setCurrentPermissionModeUpdatedAt: () => {},
        onAfterStart: async () => {
          if (pushed) return;
          pushed = true;
          if (cause === '/clear') messageQueue.push({ text: '/clear', localId: 'clear' }, { permissionMode: 'yolo' });
          else messageQueue.push({ text: 'first', localId: 'first' }, { permissionMode: 'default' });
        },
        onAfterReset: async () => {
          if (cause === '/clear') messageQueue.push({ text: 'first', localId: 'first' }, { permissionMode: 'yolo' });
        },
        startRuntimeBeforeFirstPrompt: true,
        formatPromptErrorMessage: String,
      });

      expect(runtime.reset).toHaveBeenCalledTimes(1);
      expect(sent).toEqual([{ text: 'first', agent: 'plan', effort: 'high' }]);
    });
  });

  it('restarts when mode hash changes and replays the pending message', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'first', localId: 'local-3' }, { permissionMode: 'default' });
    queue.push({ text: 'second', localId: 'local-4' }, { permissionMode: 'read-only' });

    let readyCount = 0;
    const readySpy = vi.fn(() => {
      readyCount += 1;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => readyCount >= 2,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(1, 'first');
    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(2, 'second');
    expect(runtime.reset).toHaveBeenCalledTimes(1);
    expect(runtime.startOrLoad).toHaveBeenNthCalledWith(1, {});
    expect(runtime.startOrLoad).toHaveBeenNthCalledWith(2, { resumeId: 'resume-from-runtime', importHistory: false });
  });

  it.each([
    { name: 'applies a permission-only change in the running session', appliesInPlace: true, secondMode: { permissionMode: 'yolo' } },
    { name: 'restarts when the running session cannot take the permission change', appliesInPlace: false, secondMode: { permissionMode: 'yolo' } },
    { name: 'restarts when the system prompt changes with the permission mode', appliesInPlace: true, secondMode: { permissionMode: 'yolo', appendSystemPrompt: 'Be brief.' } },
  ] as const)('$name', async ({ appliesInPlace, secondMode }) => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = Object.assign(createRuntime(), { applyPermissionModeInPlace: vi.fn(async () => appliesInPlace) });
    const permissionHandler = { setPermissionMode: vi.fn(), reset: vi.fn() } as any;

    queue.push({ text: 'first', localId: 'local-live-1' }, { permissionMode: 'default' });
    queue.push({ text: 'second', localId: 'local-live-2' }, secondMode);

    let readyCount = 0;
    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => readyCount >= 2,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => { readyCount += 1; },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    const restarted = !appliesInPlace || 'appendSystemPrompt' in secondMode;
    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(2, expect.stringContaining('second'));
    expect(runtime.reset).toHaveBeenCalledTimes(restarted ? 1 : 0);
    expect(permissionHandler.reset).toHaveBeenCalledTimes(restarted ? 1 : 0);
    expect(runtime.startOrLoad).toHaveBeenCalledTimes(restarted ? 2 : 1);
    expect(permissionHandler.setPermissionMode).toHaveBeenLastCalledWith('yolo');
  });

  it.each([
    { when: 'while its turn runs', duringTurn: true },
    { when: 'between turns', duringTurn: false },
  ])('applies a composer permission change to the running provider $when, without waiting for a prompt', async ({ duringTurn }) => {
    const session = createMutableApiSessionClientFixture<PromptLoopMetadata>({ overrides: { onUserMessage: () => undefined } });
    session.__setMetadata(createPromptLoopMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 1 }));
    const metadataWaiters: Array<(updated: boolean) => void> = [];
    session.waitForMetadataUpdate = (signal?: AbortSignal) => new Promise<boolean>((resolve) => {
      metadataWaiters.push(resolve);
      signal?.addEventListener('abort', () => resolve(false), { once: true });
    });
    const publishComposerMode = () => {
      session.__setMetadata(createPromptLoopMetadata({ permissionMode: 'yolo', permissionModeUpdatedAt: 2 }));
      for (const notify of metadataWaiters.splice(0)) notify(true);
    };
    const state = createPermissionModeQueueState({ session, initialPermissionMode: 'default' });
    const permissionHandler = createProviderEnforcedPermissionHandler({ session, logPrefix: '[LiveModeTest]' });
    let releaseTurn = () => {};
    let turnEnded = false;
    const happierApprovalAtProviderApply: unknown[] = [];
    const runtime = Object.assign(createRuntime(), {
      sendPrompt: vi.fn(async () => {
        if (duringTurn) await new Promise<void>((resolve) => { releaseTurn = resolve; });
        turnEnded = true;
      }),
      applyPermissionModeInPlace: vi.fn(async () => {
        happierApprovalAtProviderApply.push(permissionHandler.getImmediateDecision('probe', 'Edit', {})?.decision ?? null);
        return true;
      }),
    });
    state.messageQueue.push({ text: 'first', localId: 'local-live-mode-1' }, { permissionMode: 'default' });

    const abort = new AbortController();
    let shouldExit = false;
    const loop = runPermissionModePromptLoop({
      providerName: 'Test Provider', agentMessageType: 'qwen', explicitPermissionMode: undefined,
      session, messageQueue: state.messageQueue, permissionHandler, runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer: new MessageBuffer(), shouldExit: () => shouldExit,
      getAbortSignal: () => abort.signal, keepAlive: () => {}, setThinking: () => {}, sendReady: () => {},
      currentPermissionModeUpdatedAt: state.getCurrentPermissionModeUpdatedAt(),
      getCurrentPermissionMode: () => state.getCurrentPermissionMode() ?? 'default',
      setCurrentPermissionMode: state.setCurrentPermissionMode,
      setCurrentPermissionModeUpdatedAt: state.setCurrentPermissionModeUpdatedAt,
      formatPromptErrorMessage: String,
    });

    await vi.waitFor(() => expect(runtime.sendPrompt).toHaveBeenCalledTimes(1));
    if (!duringTurn) await vi.waitFor(() => expect(turnEnded && metadataWaiters.length > 0).toBe(true));
    publishComposerMode();

    await vi.waitFor(() => expect(runtime.applyPermissionModeInPlace).toHaveBeenCalledTimes(1));
    expect(turnEnded).toBe(!duringTurn);
    expect(happierApprovalAtProviderApply).toEqual(['approved']);
    expect(state.getCurrentPermissionMode()).toBe('yolo');

    shouldExit = true;
    releaseTurn();
    abort.abort();
    await loop;
    expect(runtime.sendPrompt).toHaveBeenCalledTimes(1);
    expect(runtime.reset).not.toHaveBeenCalled();
  });

  it('drops vendor resume without transcript replay when permission settings change on a runtime that requires a fresh session', async () => {
    const fetchRecentTranscriptTextItemsForAcpImport = vi.fn(async () => [
      { role: 'user' as const, text: 'Remember project codename CONTEXT-ALPHA.' },
      { role: 'agent' as const, text: 'I will keep CONTEXT-ALPHA in mind.' },
      { role: 'user' as const, text: 'second' },
    ]);
    const session = createMutableApiSessionClientFixture<PromptLoopMetadata>({
      overrides: { fetchRecentTranscriptTextItemsForAcpImport } satisfies Partial<ApiSessionClient>,
    });
    const queue = createModeQueue();
    const runtime = createRuntime();
    runtime.shouldResumeAfterPermissionModeChange = vi.fn(() => false);
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'first', localId: 'local-3b' }, { permissionMode: 'default' });
    queue.push({ text: 'second', localId: 'local-4b' }, { permissionMode: 'read-only' });

    let readyCount = 0;
    const readySpy = vi.fn(() => {
      readyCount += 1;
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => readyCount >= 2,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: readySpy,
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.sendPrompt).toHaveBeenNthCalledWith(1, 'first');
    const secondPrompt = String(runtime.sendPrompt.mock.calls[1]?.[0] ?? '');
    expect(secondPrompt).toBe('second');
    expect(fetchRecentTranscriptTextItemsForAcpImport).not.toHaveBeenCalled();
    expect(runtime.reset).toHaveBeenCalledTimes(1);
    expect(runtime.startOrLoad).toHaveBeenNthCalledWith(1, {});
    expect(runtime.startOrLoad).toHaveBeenNthCalledWith(2, {});
  });

  it('falls back to fresh start when resume fails', async () => {
    const session = createPromptLoopSession();
    const sendAgentMessageSpy = vi.spyOn(session, 'sendAgentMessage');
    const queue = createModeQueue();
    const runtime = createRuntime();
    // Simulate a backend that becomes "initialized" during a resume attempt, then fails.
    // A subsequent fresh start must reset the runtime before retrying, otherwise it would
    // error like "ACP backend is already initialized".
    let initialized = false;
    runtime.startOrLoad = vi.fn(async (opts: { resumeId?: string; importHistory?: boolean }) => {
      if (opts.resumeId) {
        initialized = true;
        throw new Error('resume failed');
      }
      if (initialized) {
        throw new Error('ACP backend is already initialized');
      }
    });
    runtime.reset = vi.fn(async () => {
      initialized = false;
    });
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-5' }, { permissionMode: 'default' });

    let shouldExit = false;
    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      initialResumeId: 'resume-id',
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.startOrLoad).toHaveBeenNthCalledWith(1, { resumeId: 'resume-id', importHistory: false });
    expect(runtime.reset).toHaveBeenCalledTimes(1);
    expect(runtime.startOrLoad).toHaveBeenNthCalledWith(2, {});
    expect(sendAgentMessageSpy).toHaveBeenCalledWith('qwen', { type: 'message', message: 'Resume failed; starting a new session.' });
    expect(runtime.sendPrompt).toHaveBeenCalledWith('hello');
  });

  it('disables ACP replay history import when resuming a forked session (acp_fork_latest)', async () => {
    const session = createPromptLoopSession();
    session.__setMetadata({
      ...createPromptLoopMetadata(),
      forkV1: {
        v: 1,
        parentSessionId: 'sess_parent',
        parentCutoffSeqInclusive: 19,
        createdAtMs: 1,
        strategy: 'acp_fork_latest',
      },
    });
    const queue = createModeQueue();
    const runtime = createRuntime();
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-fork' }, { permissionMode: 'default' });

    let shouldExit = false;
    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      initialResumeId: 'resume-id',
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
    });

    expect(runtime.startOrLoad).toHaveBeenCalledWith({ resumeId: 'resume-id', importHistory: false });
  });

  it('falls back normally when an initial resume fails without a native identity mismatch', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    runtime.startOrLoad = vi.fn(async (opts: { resumeId?: string; importHistory?: boolean }) => {
      if (opts.resumeId) {
        throw new Error('resume failed');
      }
    });
    const messageBuffer = new MessageBuffer();
    const onStrictInitialResumeFailure = vi.fn(async () => undefined);
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-6' }, { permissionMode: 'default' });

    let shouldExit = false;
    await expect((runPermissionModePromptLoop as unknown as (params: any) => Promise<void>)({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      initialResumeId: 'resume-id',
      strictInitialResume: true,
      onStrictInitialResumeFailure,
      formatPromptErrorMessage: (error: unknown) => `Error: ${String(error)}`,
    })).resolves.toBeUndefined();

    expect(runtime.startOrLoad).toHaveBeenCalledWith({ resumeId: 'resume-id', importHistory: false });
    expect(runtime.startOrLoad).toHaveBeenCalledWith({});
    expect(runtime.sendPrompt).toHaveBeenCalledWith('hello');
    expect(runtime.reset).toHaveBeenCalledTimes(1);
    expect(onStrictInitialResumeFailure).not.toHaveBeenCalled();
  });

  it('reports a provider-classified strict native identity mismatch to its record owner', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    const identityMismatch = Object.assign(
      new Error('requested provider session did not resume'),
      { happierNativeResumeIdentityMismatch: true },
    );
    runtime.startOrLoad = vi.fn(async () => {
      throw identityMismatch;
    });
    const onStrictInitialResumeFailure = vi.fn(async () => undefined);
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;
    queue.push({ text: 'hello', localId: 'local-strict-mismatch' }, { permissionMode: 'default' });

    const error = await (runPermissionModePromptLoop as unknown as (params: any) => Promise<void>)({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => false,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {},
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      initialResumeId: 'resume-id',
      strictInitialResume: true,
      onStrictInitialResumeFailure,
      formatPromptErrorMessage: (cause: unknown) => `Error: ${String(cause)}`,
    }).catch((caught: unknown) => caught as Error);

    expect(error).toMatchObject({ name: 'StrictInitialResumeError', cause: identityMismatch });
    expect(onStrictInitialResumeFailure).toHaveBeenCalledWith({
      resumeId: 'resume-id',
      error: identityMismatch,
    });
  });

  it('fails closed on resume failure when the provider requires non-silent resume', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    runtime.startOrLoad = vi.fn(async (opts: { resumeId?: string; importHistory?: boolean }) => {
      if (opts.resumeId) {
        throw new Error('session not found');
      }
    });
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-7' }, { permissionMode: 'default' });

    const error = await (runPermissionModePromptLoop as unknown as (params: any) => Promise<void>)({
      providerName: 'Test Provider',
      agentMessageType: 'cursor',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => false,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {},
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      initialResumeId: 'resume-id',
      failClosedOnResumeFailure: true,
      formatPromptErrorMessage: (caught: unknown) => `Error: ${String(caught)}`,
    }).catch((caught: unknown) => caught as Error);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe('ResumeFailClosedError');
    expect(runtime.startOrLoad).toHaveBeenCalledTimes(1);
    expect(runtime.startOrLoad).toHaveBeenCalledWith({ resumeId: 'resume-id', importHistory: false });
    expect(runtime.reset).toHaveBeenCalledTimes(1);
    expect(runtime.sendPrompt).not.toHaveBeenCalled();
  });

  it('offers to continue with history when a fail-closed resume finds the native conversation gone', async () => {
    const runFailedResume = async (resumeError: Error) => {
      const session = createPromptLoopSession();
      const sendSessionEvent = vi.fn();
      const sendAgentMessage = vi.fn();
      Object.assign(session, { sendSessionEvent, sendAgentMessage });
      const queue = createModeQueue();
      const runtime = createRuntime();
      runtime.startOrLoad = vi.fn(async (opts: { resumeId?: string }) => {
        if (opts.resumeId) throw resumeError;
      });
      queue.push({ text: 'hello', localId: 'local-9' }, { permissionMode: 'default' });
      const error = await (runPermissionModePromptLoop as unknown as (params: any) => Promise<void>)({
        providerName: 'Test Provider',
        agentMessageType: 'agy',
        explicitPermissionMode: undefined,
        session,
        messageQueue: queue,
        permissionHandler: { setPermissionMode: vi.fn(), reset: vi.fn() } as any,
        runtime,
        createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
        messageBuffer: new MessageBuffer(),
        shouldExit: () => false,
        getAbortSignal: () => new AbortController().signal,
        keepAlive: () => {},
        setThinking: () => {},
        sendReady: () => {},
        currentPermissionModeUpdatedAt: 0,
        setCurrentPermissionMode: () => {},
        setCurrentPermissionModeUpdatedAt: () => {},
        initialResumeId: 'resume-id',
        failClosedOnResumeFailure: true,
        formatPromptErrorMessage: (caught: unknown) => String(caught),
      }).catch((caught: unknown) => caught as Error);
      expect((error as Error).name).toBe('ResumeFailClosedError');
      expect(runtime.sendPrompt).not.toHaveBeenCalled();
      const actions = [...sendSessionEvent.mock.calls, ...sendAgentMessage.mock.calls]
        .map((call) => call.find((arg: unknown) => typeof arg === 'object' && arg !== null && 'message' in arg))
        .map((event: any) => event?.actionV1 ?? null);
      return { actions, sendSessionEvent };
    };

    const missing = await runFailedResume(Object.assign(new Error('Session not found'), { happierNativeSessionMissing: true }));
    expect(missing.actions).toEqual([{ kind: 'continue_with_history' }]);
    expect(missing.sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message',
      message: expect.stringContaining('Session not found'),
    }));

    // Any other resume failure (auth, transport, quota) is not proof the conversation is gone.
    const other = await runFailedResume(new Error('Authentication required'));
    expect(other.actions).toEqual([null]);
  });

  it('performs exactly one load and never a fresh start when a fail-closed resume succeeds', async () => {
    const session = createPromptLoopSession();
    const queue = createModeQueue();
    const runtime = createRuntime();
    runtime.startOrLoad = vi.fn(async () => undefined);
    const messageBuffer = new MessageBuffer();
    const permissionHandler = {
      setPermissionMode: vi.fn(),
      reset: vi.fn(),
    } as any;

    queue.push({ text: 'hello', localId: 'local-8' }, { permissionMode: 'default' });

    let shouldExit = false;
    await (runPermissionModePromptLoop as unknown as (params: any) => Promise<void>)({
      providerName: 'Test Provider',
      agentMessageType: 'cursor',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler,
      runtime,
      createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
      messageBuffer,
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => {},
      setThinking: () => {},
      sendReady: () => {
        shouldExit = true;
      },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => {},
      setCurrentPermissionModeUpdatedAt: () => {},
      initialResumeId: 'resume-id',
      failClosedOnResumeFailure: true,
      formatPromptErrorMessage: (caught: unknown) => `Error: ${String(caught)}`,
    });

    expect(runtime.startOrLoad).toHaveBeenCalledTimes(1);
    expect(runtime.startOrLoad).toHaveBeenCalledWith({ resumeId: 'resume-id', importHistory: false });
    expect(runtime.reset).not.toHaveBeenCalled();
    expect(runtime.sendPrompt).toHaveBeenCalledTimes(1);
  });

  it('does not wait before exiting when shutdown aborted the input wait', async () => {
    // Only the timers are faked, so a retry delay that is started here can never finish on its own.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const session = createPromptLoopSession();
      session.waitForPendingEligibilityUpdate = vi.fn(
        (signal?: AbortSignal) =>
          new Promise<boolean>((resolve) => {
            signal?.addEventListener('abort', () => resolve(false), { once: true });
          }),
      );
      const queue = createModeQueue();
      const runtime = createRuntime();
      const messageBuffer = new MessageBuffer();
      const permissionHandler = {
        setPermissionMode: vi.fn(),
        reset: vi.fn(),
      } as any;

      const abortController = new AbortController();
      let shouldExit = false;
      let exited = false;
      const loopPromise = (runPermissionModePromptLoop as unknown as (params: any) => Promise<void>)({
        providerName: 'Test Provider',
        agentMessageType: 'cursor',
        explicitPermissionMode: undefined,
        session,
        messageQueue: queue,
        permissionHandler,
        runtime,
        createOverrideSynchronizer: () => ({ syncFromMetadata: () => {}, flushPendingAfterStart: async () => {} }),
        messageBuffer,
        shouldExit: () => shouldExit,
        getAbortSignal: () => abortController.signal,
        keepAlive: () => {},
        setThinking: () => {},
        sendReady: () => {},
        currentPermissionModeUpdatedAt: 0,
        setCurrentPermissionMode: () => {},
        setCurrentPermissionModeUpdatedAt: () => {},
        formatPromptErrorMessage: (caught: unknown) => `Error: ${String(caught)}`,
      }).then(() => {
        exited = true;
      });

      // The loop parks in its input wait with nothing queued.
      for (let index = 0; index < 10; index += 1) {
        await waitForPromptLoopTick();
      }
      expect(exited).toBe(false);

      // Shutdown: exit is requested first, then the wait is aborted, so the wait answers `null` while exiting.
      shouldExit = true;
      abortController.abort();
      for (let index = 0; index < 10 && !exited; index += 1) {
        await waitForPromptLoopTick();
      }

      expect(exited).toBe(true);
      await loopPromise;
    } finally {
      vi.useRealTimers();
    }
  });
});
