import { describe, expect, it, vi } from 'vitest';
import type { Metadata } from '@/api/types';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import type { RuntimeTurnOperations } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { createSessionPromptPlanResolver } from '@/agent/prompting/coding/sessionPromptPlan';
import { runPermissionModePromptLoop } from './runPermissionModePromptLoop';

function createModeQueue() {
  return new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
    (mode) => JSON.stringify(mode),
    {
      batcher: (messages) => combinePermissionModeQueuedPrompts(messages),
    },
  );
}

function createRuntime() {
  return {
    beginTurnLifecycle: vi.fn(),
    sendTurnPrompt: vi.fn<RuntimeTurnOperations['sendTurnPrompt']>(async () => undefined),
    steerInFlightTurn: vi.fn(async () => undefined),
    waitForTurnCompletion: vi.fn(async () => undefined),
    subscribeRuntimeEvents: vi.fn(() => () => undefined),
    respondToPermission: vi.fn(async () => undefined),
    cancelTurn: vi.fn(async () => undefined),
    readSessionIdentity: vi.fn(() => ({ sessionId: 'runtime-session' })),
    updateSessionRuntimeConfig: vi.fn(async () => undefined),
    resetOrDisposeRuntime: vi.fn(async () => undefined),
    isProviderNativeCommand: vi.fn((_prompt: string) => false),
  };
}

function createSelectedToolBindings() {
  return [{
    tool: {
      toolId: 'example.agent-context-companion/review-summary-tool',
      actionId: 'review-summary',
      name: 'review_summary',
      title: 'Review summary',
      description: 'Summarize the bounded review transcript.',
      inputSchema: { type: 'object', additionalProperties: false },
      surfaces: ['agent', 'mcp'],
    },
    expectedContributorOccurrenceId: 'occurrence-g',
  }] as const;
}

describe('runPermissionModePromptLoop turn-preparation overlap', () => {
  it('overlaps independent agent composition and session prompt plan sources while preserving excludePluginIds, tool selection, and prompt parity', async () => {
    const session = createMutableApiSessionClientFixture<Metadata>({
      overrides: { sessionId: 'session-turn-prep-overlap' },
    });
    session.__setMetadata(createTestMetadata({
      path: '',
      permissionMode: 'default',
      permissionModeUpdatedAt: 0,
    }));
    const queue = createModeQueue();
    queue.push({ text: 'ship warm start', localId: 'local-overlap' }, { permissionMode: 'default' });
    const runtime = createRuntime();
    let shouldExit = false;

    let inFlight = 0;
    let maxConcurrent = 0;
    let compositionSettled = false;
    let compositionSettledBeforeResolvePrompt = false;
    let observedExcludePluginIds: readonly string[] | undefined;

    const resolveAgentCompositionBeforeDispatch = vi.fn(async () => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      try {
        await new Promise<void>(resolve => setTimeout(resolve, 40));
        compositionSettled = true;
        return {
          managedPluginIds: ['example.agent-context-companion'],
          selectedTools: [{
            pluginId: 'example.agent-context-companion',
            localId: 'review-summary-tool',
          }],
          selectedToolBindings: createSelectedToolBindings(),
          prompt: 'COMPOSITION_BLOCK',
        };
      } finally {
        inFlight -= 1;
      }
    });

    const unusedBridge = async (): Promise<never> => { throw new Error('unused'); };
    const planResolver = createSessionPromptPlanResolver({
      opts: { credentials: { token: 'fixture', encryption: null } } as never,
      session: {
        sessionId: 'session-turn-prep-overlap',
        getMetadataSnapshot: () => session.getMetadataSnapshot(),
        enqueueSessionEventCommitted: vi.fn(async () => ({ persisted: true, delivered: true })),
      },
      agentId: 'codex',
      machineId: 'test-machine',
      directory: '',
      memoryRecallGuidanceEnabled: false,
      readNativeSessionId: () => 'provider-session-overlap',
      resolveRoleContext: async () => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        try {
          await new Promise<void>(resolve => setTimeout(resolve, 40));
          return {
            role: {
              roleId: 'overlap-role',
              name: 'Overlap role',
              instructions: [{ kind: 'inline' as const, id: 'inline', scope: 'session' as const, text: 'ROLE_OVERLAP_INSTRUCTIONS' }],
              engine: { agentTargetKey: 'agent:codex', modelId: 'test-model' },
              runsAs: { kind: 'session' as const },
              workspaceWrites: 'allow' as const,
              secondOpinion: 'off' as const,
              enabled: true,
            },
          };
        } finally {
          inFlight -= 1;
        }
      },
      daemonBridge: {
        resolvePrompt: async ({ excludePluginIds }) => {
          compositionSettledBeforeResolvePrompt = compositionSettled;
          observedExcludePluginIds = excludePluginIds;
          return {
            kind: 'prompt' as const,
            promptAssetBlocks: [],
            toolPromptContributions: [],
          };
        },
        resolveAgentComposition: unusedBridge,
        resolveComposerReference: unusedBridge,
        resolveComposerAttachment: unusedBridge,
        afterComposerAttachmentMessageAccepted: unusedBridge,
        transformAgentContext: unusedBridge,
        transformSessionInput: unusedBridge,
        transformAgentRequest: unusedBridge,
      },
    });
    const setActiveAgentCompositionToolSelection = vi.fn();

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler: { setPermissionMode: vi.fn(), reset: vi.fn() },
      runtime: runtime as unknown as Parameters<typeof runPermissionModePromptLoop>[0]['runtime'],
      createOverrideSynchronizer: () => ({
        syncFromMetadata: () => undefined,
        flushPendingAfterStart: async () => undefined,
      }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => undefined,
      setThinking: () => undefined,
      sendReady: () => { shouldExit = true; },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => undefined,
      setCurrentPermissionModeUpdatedAt: () => undefined,
      resolveAgentCompositionBeforeDispatch,
      resolveFreshSessionSystemPrompt: planResolver,
      setActiveAgentCompositionToolSelection,
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
      registerProviderAcceptedEffect: () => undefined,
    } as Parameters<typeof runPermissionModePromptLoop>[0]);

    // Cost contract: agent composition and independent prompt-plan sources overlap concurrently.
    expect(maxConcurrent).toBe(2);
    // Custody / ordering invariant: daemon resolvePrompt still awaits composition and receives exact excludePluginIds.
    expect(compositionSettledBeforeResolvePrompt).toBe(true);
    expect(observedExcludePluginIds).toEqual(['example.agent-context-companion']);
    expect(setActiveAgentCompositionToolSelection).toHaveBeenNthCalledWith(1, {
      managedPluginIds: ['example.agent-context-companion'],
      selectedTools: [{
        pluginId: 'example.agent-context-companion',
        localId: 'review-summary-tool',
      }],
      selectedToolBindings: createSelectedToolBindings(),
    });
    expect(setActiveAgentCompositionToolSelection).toHaveBeenLastCalledWith(null);
    const dispatchedPrompt = (runtime.sendTurnPrompt.mock.calls as unknown as Array<[string]>)[0]?.[0] ?? '';
    expect(dispatchedPrompt).toContain('ROLE_OVERLAP_INSTRUCTIONS');
    expect(dispatchedPrompt).toContain('COMPOSITION_BLOCK');
    expect(dispatchedPrompt.endsWith('ship warm start')).toBe(true);
  });

  it('releases durable replay-seed association cleanly when concurrent agent composition fails before dispatch', async () => {
    const session = createMutableApiSessionClientFixture<Metadata>({
      overrides: { sessionId: 'session-turn-prep-seed-release' },
    });
    session.__setMetadata({
      ...createTestMetadata({
        path: '',
        permissionMode: 'default',
        permissionModeUpdatedAt: 0,
      }),
      replaySeedV1: {
        v: 1,
        seedText: 'SEED_TEXT',
        sourceSessionId: 'parent-session',
        sourceCutoffSeqInclusive: 1,
        createdAtMs: 123,
      },
    });
    const queue = createModeQueue();
    queue.push({ text: 'hello', localId: 'local-seed-fail' }, { permissionMode: 'default' });
    const runtime = createRuntime();
    let shouldExit = false;

    const unusedBridge = async (): Promise<never> => { throw new Error('unused'); };
    const planResolver = createSessionPromptPlanResolver({
      opts: { credentials: { token: 'fixture', encryption: null } } as never,
      session: {
        sessionId: 'session-turn-prep-seed-release',
        getMetadataSnapshot: () => session.getMetadataSnapshot(),
        enqueueSessionEventCommitted: vi.fn(async () => ({ persisted: true, delivered: true })),
      },
      agentId: 'codex',
      machineId: 'test-machine',
      directory: '',
      memoryRecallGuidanceEnabled: false,
      readNativeSessionId: () => 'provider-session-seed-fail',
      daemonBridge: {
        resolvePrompt: async () => ({
          kind: 'prompt' as const,
          promptAssetBlocks: [],
          toolPromptContributions: [],
        }),
        resolveAgentComposition: unusedBridge,
        resolveComposerReference: unusedBridge,
        resolveComposerAttachment: unusedBridge,
        afterComposerAttachmentMessageAccepted: unusedBridge,
        transformAgentContext: unusedBridge,
        transformSessionInput: unusedBridge,
        transformAgentRequest: unusedBridge,
      },
    });

    await runPermissionModePromptLoop({
      providerName: 'Test Provider',
      agentMessageType: 'qwen',
      explicitPermissionMode: undefined,
      session,
      messageQueue: queue,
      permissionHandler: { setPermissionMode: vi.fn(), reset: vi.fn() },
      runtime: runtime as unknown as Parameters<typeof runPermissionModePromptLoop>[0]['runtime'],
      createOverrideSynchronizer: () => ({
        syncFromMetadata: () => undefined,
        flushPendingAfterStart: async () => undefined,
      }),
      messageBuffer: new MessageBuffer(),
      shouldExit: () => shouldExit,
      getAbortSignal: () => new AbortController().signal,
      keepAlive: () => undefined,
      setThinking: () => undefined,
      sendReady: () => { shouldExit = true; },
      currentPermissionModeUpdatedAt: 0,
      setCurrentPermissionMode: () => undefined,
      setCurrentPermissionModeUpdatedAt: () => undefined,
      resolveAgentCompositionBeforeDispatch: async () => {
        throw new Error('composition unavailable before provider dispatch');
      },
      resolveFreshSessionSystemPrompt: planResolver,
      formatPromptErrorMessage: (error) => `Error: ${String(error)}`,
      registerProviderAcceptedEffect: () => undefined,
    } as Parameters<typeof runPermissionModePromptLoop>[0]);

    expect(runtime.sendTurnPrompt).not.toHaveBeenCalled();
    expect(session.__getMetadata()?.replaySeedV1).toMatchObject({ seedText: 'SEED_TEXT' });
    expect(session.__getMetadata()?.replaySeedV1?.dispatchedToLocalId).toBeUndefined();
  });
});
