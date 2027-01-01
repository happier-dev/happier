import { describe, expect, it, vi } from 'vitest';

import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createTestAcpRuntime as createAcpRuntime } from '@/testkit/backends/acpRuntime';
import { createFakeAcpRuntimeBackend } from '@/testkit/backends/acpRuntimeBackend';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { createBasicSessionClient, createBasicSessionClientWithOverrides } from '@/testkit/backends/sessionFixtures';

describe('createAcpRuntime (in-flight steer)', () => {
  it('exposes turn-in-flight state and steerPrompt when enabled', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPrompt = vi.fn(async () => {});

    const runtime = createAcpRuntime({
      provider: 'codex',
      directory: '/tmp',
      session: createBasicSessionClient(),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true },
    } as any);

    expect(typeof (runtime as any).supportsInFlightSteer).toBe('function');
    expect((runtime as any).supportsInFlightSteer()).toBe(true);

    expect(typeof (runtime as any).isTurnInFlight).toBe('function');
    expect((runtime as any).isTurnInFlight()).toBe(false);

    runtime.beginTurn();
    expect((runtime as any).isTurnInFlight()).toBe(true);

    await (runtime as any).startOrLoad({});
    await (runtime as any).steerPrompt('steer text');

    expect(backend.sendSteerPrompt).toHaveBeenCalledWith('sess_1', 'steer text');

    await runtime.flushTurn();
    expect((runtime as any).isTurnInFlight()).toBe(false);
  });

  it.each(['reset', 'stop'] as const)('rejects explicit steering when %s wins before dispatch', async (action) => {
    const sendSteerPrompt = vi.fn(async () => {});
    const backend = { ...createFakeAcpRuntimeBackend(), sendSteerPrompt };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      session: createBasicSessionClient(),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true },
    });
    await runtime.startOrLoad({});
    runtime.beginTurn();

    const sent = runtime.steerPrompt('steer text');
    const result = sent.then(() => null, (error: unknown) => error);
    if (action === 'reset') await runtime.reset();
    else await runtime.cancel();

    expect(await result).toBeInstanceOf(Error);
    expect(sendSteerPrompt).not.toHaveBeenCalled();
    expect(runtime.isTurnInFlight()).toBe(false);
  });

  it('tells the backend a begun turn is still waiting to start, so resumed provider work cannot take its place', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    const installed: { isPending: () => boolean } = { isPending: () => { throw new Error('not installed'); } };
    backend.setHostTurnStartPending = (isPending: () => boolean) => { installed.isPending = isPending; };
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      session: createBasicSessionClient(),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true },
    } as any);

    runtime.beginTurn();
    await runtime.startOrLoad({});
    expect(installed.isPending()).toBe(true);
    expect((runtime as any).supportsInFlightSteer()).toBe(true);

    backend.emit({ type: 'status', status: 'running' });
    expect(installed.isPending()).toBe(false);

    await runtime.flushTurn();
    expect(installed.isPending()).toBe(false);
  });

  it('starts a new assistant row for the reply to a steered message', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPrompt = vi.fn(async () => {});
    const finalTextByLocalId = new Map<string, string>();
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({
        sendAgentMessageCommitted: async (_provider: unknown, body: any, opts: { localId: string }) => {
          if (body?.type === 'message') finalTextByLocalId.set(opts.localId, body.message);
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true },
    } as any);

    await runtime.startOrLoad({});
    runtime.beginTurn();
    backend.emit({ type: 'model-output', textDelta: 'Want me to add it?' });
    await runtime.steerPrompt('Where can I get the code?');
    backend.emit({ type: 'model-output', textDelta: 'Today there is no button.' });
    await runtime.flushTurn();

    expect([...finalTextByLocalId.values()]).toEqual(['Want me to add it?', 'Today there is no button.']);
  });

  it('keeps the rest of a reply in its row when the agent finishes that reply before answering a steer', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPrompt = vi.fn(async () => {});
    const finalTextByLocalId = new Map<string, string>();
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({
        sendAgentMessageCommitted: async (_provider: unknown, body: any, opts: { localId: string }) => {
          if (body?.type === 'message') finalTextByLocalId.set(opts.localId, body.message);
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
    } as any);

    await runtime.startOrLoad({});
    runtime.beginTurn();
    backend.emit({ type: 'model-output', textDelta: 'one two' });
    await runtime.steerPrompt('Also add BANANA');
    backend.emit({ type: 'model-output', textDelta: ' three' });
    backend.emit({ type: 'token-count', key: 'acp-usage-update', tokens: { total: 10, used: 10 }, source: 'acp-usage-update' });
    backend.emit({ type: 'model-output', textDelta: '\n\none two three BANANA' });
    await runtime.flushTurn();

    expect([...finalTextByLocalId.values()]).toEqual(['one two three', '\n\none two three BANANA']);
  });

  it('starts the steer reply at once when no reply is streaming, even if the agent finishes replies first', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPrompt = vi.fn(async () => {});
    const finalTextByLocalId = new Map<string, string>();
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({
        sendAgentMessageCommitted: async (_provider: unknown, body: any, opts: { localId: string }) => {
          if (body?.type === 'message') finalTextByLocalId.set(opts.localId, body.message);
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
    } as any);

    await runtime.startOrLoad({});
    runtime.beginTurn();
    backend.emit({ type: 'model-output', textDelta: 'Done.' });
    backend.emit({ type: 'token-count', key: 'acp-usage-update', tokens: { total: 10, used: 10 }, source: 'acp-usage-update' });
    await runtime.steerPrompt('One more thing');
    backend.emit({ type: 'model-output', textDelta: 'Sure.' });
    await runtime.flushTurn();

    expect([...finalTextByLocalId.values()]).toEqual(['Done.', 'Sure.']);
  });

  it('keeps a reply that had not started yet in its own row when the steer arrives before it', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPrompt = vi.fn(async () => {});
    const finalTextByLocalId = new Map<string, string>();
    const runtime = createAcpRuntime({
      provider: 'agy',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({
        sendAgentMessageCommitted: async (_provider: unknown, body: any, opts: { localId: string }) => {
          if (body?.type === 'message') finalTextByLocalId.set(opts.localId, body.message);
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true, replyBoundary: 'usage_report' },
    } as any);

    await runtime.startOrLoad({});
    runtime.beginTurn();
    await runtime.steerPrompt('Also add CHERRY');
    // agy reports usage at turn start, before any reply text; that report ends no reply.
    backend.emit({ type: 'token-count', key: 'acp-usage-update', tokens: { total: 0, used: 0 }, source: 'acp-usage-update' });
    backend.emit({ type: 'model-output', textDelta: 'one\ntwo' });
    backend.emit({ type: 'token-count', key: 'acp-usage-update', tokens: { total: 10, used: 10 }, source: 'acp-usage-update' });
    backend.emit({ type: 'model-output', textDelta: '\n\nCHERRY' });
    await runtime.flushTurn();

    expect([...finalTextByLocalId.values()]).toEqual(['one\ntwo', '\n\nCHERRY']);
  });

  it('forwards steerPrompt delivery identity to the backend when provided', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPrompt = vi.fn(async () => {});
    const runtime = createAcpRuntime({
      provider: 'codex',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({}),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true },
    } as any);

    await (runtime as any).startOrLoad({});
    await (runtime as any).steerPrompt('steer text', {
      localId: ' local-1\n',
      localIds: [' local-1\n'],
      userMessageSeq: 1,
      userMessageSeqs: [1],
    });

    expect(backend.sendSteerPrompt).toHaveBeenCalledWith('sess_1', 'steer text', {
      localId: ' local-1\n',
      localIds: [' local-1\n'],
      userMessageSeq: 1,
      userMessageSeqs: [1],
    });
  });

  it('reports steer acceptance only after the exact ACP prompt response', async () => {
    let resolveFinalResponse!: (evidence: {
      kind: 'exact_final_response';
      response: { stopReason: 'end_turn' };
    }) => void;
    const finalResponseEvidence = new Promise<{
      kind: 'exact_final_response';
      response: { stopReason: 'end_turn' };
    }>((resolve) => {
      resolveFinalResponse = resolve;
    });
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPromptWithEvidence = vi.fn(async () => ({
      kind: 'effect_may_have_occurred' as const,
      finalResponseEvidence,
    }));
    const onProviderPromptAccepted = vi.fn();
    const runtime = createAcpRuntime({
      provider: 'codex',
      directory: '/tmp',
      session: createBasicSessionClient(),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true },
    } as any);

    await runtime.startOrLoad({});
    await runtime.steerPrompt('steer text', { onProviderPromptAccepted });

    expect(onProviderPromptAccepted).not.toHaveBeenCalled();
    resolveFinalResponse({
      kind: 'exact_final_response',
      response: { stopReason: 'end_turn' },
    });
    await vi.waitFor(() => {
      expect(onProviderPromptAccepted).toHaveBeenCalledTimes(1);
    });
  });

  it('owns one shared Pending pump and cancels it at the turn boundary', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPrompt = vi.fn(async () => {});

    let activePumps = 0;
    const runtime = createAcpRuntime({
      provider: 'codex',
      directory: '/tmp',
      session: createBasicSessionClient(),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true },
      pendingQueue: {
        drainDuringTurn: true,
        inputConsumer: {
          drainPending: async () => ({ materialized: 0, stoppedReason: 'no_pending' }),
          pumpPendingWhileActive: async ({ abortSignal }: { abortSignal: AbortSignal }) => {
            activePumps += 1;
            try {
              await new Promise<void>((resolve) => {
                if (abortSignal.aborted) return resolve();
                abortSignal.addEventListener('abort', () => resolve(), { once: true });
              });
            } finally {
              activePumps -= 1;
            }
          },
        },
      },
    } as any);

    runtime.beginTurn();
    await (runtime as any).startOrLoad({});

    await vi.waitFor(
      () => {
        expect(activePumps).toBe(1);
      },
      { timeout: 250 },
    );

    await runtime.flushTurn();
    await vi.waitFor(() => {
      expect(activePumps).toBe(0);
    });
  });

  it('publishes in-flight steer capability state for UI submit routing', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPrompt = vi.fn(async () => {});
    let agentState: any = { requests: {}, completedRequests: {} };
    const session = createBasicSessionClientWithOverrides({
      updateAgentState: (updater: (state: any) => any) => {
        agentState = updater(agentState);
      },
    } as any);

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true },
    } as any);

    expect(agentState.capabilities).toMatchObject({
      inFlightSteer: true,
      inFlightSteerSupported: true,
      inFlightSteerAvailable: false,
    });

    runtime.beginTurn();
    expect(agentState.capabilities).toMatchObject({
      inFlightSteer: true,
      inFlightSteerSupported: true,
      inFlightSteerAvailable: true,
    });

    await runtime.flushTurn();
    expect(agentState.capabilities).toMatchObject({
      inFlightSteer: true,
      inFlightSteerSupported: true,
      inFlightSteerAvailable: false,
    });
  });

  it('throws when sendSteerPrompt is unavailable', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendPrompt = vi.fn(async () => {});

    const runtime = createAcpRuntime({
      provider: 'codex',
      directory: '/tmp',
      session: createBasicSessionClient(),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled: true },
    } as any);

    runtime.beginTurn();
    await (runtime as any).startOrLoad({});
    await expect((runtime as any).steerPrompt('steer fallback')).rejects.toThrow(
      /does not support in-flight steer/i,
    );

    expect(backend.sendPrompt).not.toHaveBeenCalled();

    await runtime.flushTurn();
  });
});

describe('createAcpRuntime (in-flight steer unavailable-reason seam, lane P)', () => {
  function createRuntimeWithStateCapture(enabled: boolean) {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_1' }) as any;
    backend.sendSteerPrompt = vi.fn(async () => {});
    let state: any = {};
    const session = createBasicSessionClientWithOverrides({
      updateAgentState: ((updater: any) => {
        state = updater(state);
      }) as any,
    } as any);
    const runtime = createAcpRuntime({
      provider: 'codex',
      directory: '/tmp',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
      inFlightSteer: { enabled },
    } as any);
    return { runtime, getState: () => state };
  }

  it('publishes backend_unsupported when in-flight steer is disabled', () => {
    const { getState } = createRuntimeWithStateCapture(false);
    expect(getState().capabilities?.inFlightSteerUnavailableReason).toBe('backend_unsupported');
    expect(typeof getState().capabilities?.inFlightSteerStateAt).toBe('number');
  });

  it('publishes unsafe_window between turns and clears the reason while a turn is in flight', async () => {
    const { runtime, getState } = createRuntimeWithStateCapture(true);

    expect(getState().capabilities?.inFlightSteerAvailable).toBe(false);
    expect(getState().capabilities?.inFlightSteerUnavailableReason).toBe('unsafe_window');

    runtime.beginTurn();
    expect(getState().capabilities?.inFlightSteerAvailable).toBe(true);
    expect(getState().capabilities?.inFlightSteerUnavailableReason ?? null).toBeNull();

    await runtime.flushTurn();
    expect(getState().capabilities?.inFlightSteerAvailable).toBe(false);
    expect(getState().capabilities?.inFlightSteerUnavailableReason).toBe('unsafe_window');
  });
});
