import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';

import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/ProviderEnforcedPermissionHandler';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { registerPermissionModeMessageQueueBinding } from '@/agent/runtime/permission/bindPermissionModeQueue';
import type { PermissionModeQueuedPrompt } from '@/agent/runtime/permission/permissionModeQueuedPrompt';
import { resolveRuntimeAwarePendingForegroundSteerability } from '@/agent/runtime/sessionInput/pendingQueueDrainPolicy';
import { createSessionProviderInputConsumer } from '@/agent/runtime/sessionInput/SessionProviderInputConsumer';
import { createTurnAssistantPreviewTracker } from '@/agent/runtime/turnAssistantPreviewTracker';
import type { AgentState, PermissionMode, UserMessage } from '@/api/types';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { MessageBuffer } from '@/ui/ink/messageBuffer';

import { resolveOpenCodeProviderAttachTargetWithManagedServerFallback } from './attach/evaluateOpenCodeProviderAttachEligibility';
import { createOpenCodeProviderConfig } from './runOpenCode';
import { createManagedOpenCodeClientFixture, createOpenCodeSseResponse } from './server/managedOpenCodeClient.testkit';
import { readOpenCodeSessionRuntimeHandleFromMetadata } from './utils/opencodeSessionAffinity';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('OpenCode runner lifecycle affinity', () => {
  it('publishes the selected managed affinity again after resetting and restarting the same runtime', async () => {
    const fixture = await createManagedOpenCodeClientFixture();
    const streams: ReturnType<typeof createOpenCodeSseResponse>[] = [];
    let sessionsCreated = 0;
    // The provider HTTP boundary is substituted; runtime, client, state selection and publication stay real.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === '/global/health') return Response.json({ healthy: true, version: '1.18.33' });
      if (url.pathname === '/session' && init?.method === 'POST') {
        return Response.json({ id: `ses_restart_${++sessionsCreated}` });
      }
      if (url.pathname === '/event') {
        const stream = createOpenCodeSseResponse(init?.signal);
        streams.push(stream);
        stream.send({ type: 'server.connected', properties: {} });
        return stream.response;
      }
      if (url.pathname === '/mcp') return Response.json({ happier: { status: 'connected' } });
      if (url.pathname === '/config') return Response.json({});
      return Response.json([]);
    });
    const session = createMutableApiSessionClientFixture({
      metadata: createTestMetadata({ flavor: 'opencode', path: fixture.homeDir }),
      overrides: {
        sendSessionEvent: () => {},
        updateAgentState: async () => {},
        materializeNextPendingMessageSafely: async () => ({ type: 'no_pending' }),
      },
    });
    session.ensureMetadataSnapshot = async () => session.getMetadataSnapshot();
    const config = createOpenCodeProviderConfig({
      credentials: { token: 'fixture', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      startedBy: 'daemon',
    });
    const consumer = createSessionProviderInputConsumer({
      session, messageQueue: new MessageQueue2<unknown, unknown>(() => 'fixture'),
    });
    const runtime = config.createRuntime({
      directory: fixture.homeDir, metadata: session.getMetadataSnapshot()!, machineId: 'fixture-machine', session,
      messageBuffer: new MessageBuffer(), mcpServers: {},
      permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[affinity-test]' }),
      getPermissionMode: () => 'default', getAbortSignal: () => new AbortController().signal,
      setThinking: () => {}, memoryRecallGuidanceEnabled: false, toolDelivery: 'native_mcp',
      processEnv: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0' },
      providerInputConsumer: consumer, turnAssistantPreviewTracker: createTurnAssistantPreviewTracker(),
      requestRunnerTermination: () => {},
    });
    try {
      // A second session keeps the shared server alive across this runner's reset.
      await fixture.createClient({ directory: fixture.homeDir, messageBuffer: new MessageBuffer() });
      const selected = await fixture.publish();
      for (let start = 1; start <= 3; start += 1) {
        await runtime.startOrLoad({});
        await config.onAfterStart?.({ session, runtime, initialControlsApplied: true, prepareLocalAttachment: async () => true });
        await vi.waitFor(() => expect(readOpenCodeSessionRuntimeHandleFromMetadata(session.getMetadataSnapshot()).vendorSessionId)
          .toBe(`ses_restart_${start}`));
        expect(readOpenCodeSessionRuntimeHandleFromMetadata(session.getMetadataSnapshot()).managedServerLaunchFingerprint)
          .toBe(selected.launchEnvFingerprint);

        // Standalone attach must use persisted affinity even under another shell's launch context.
        const previousAuth = process.env.OPENCODE_AUTH_CONTENT;
        process.env.OPENCODE_AUTH_CONTENT = 'another-account';
        try {
          await expect(resolveOpenCodeProviderAttachTargetWithManagedServerFallback({ metadata: session.getMetadataSnapshot()! }))
            .resolves.toMatchObject({ eligible: true, baseUrl: selected.baseUrl,
              managedServerLaunchFingerprint: selected.launchEnvFingerprint });
        } finally {
          if (previousAuth === undefined) delete process.env.OPENCODE_AUTH_CONTENT;
          else process.env.OPENCODE_AUTH_CONTENT = previousAuth;
        }
        await runtime.reset();
        await config.onAfterReset?.({ session, runtime });
      }
    } finally {
      await runtime.reset();
      await config.onDispose?.({ session, runtime });
      for (const stream of streams) stream.close();
      await consumer.closeProviderInputAdmissionAndWaitForDispatches();
      await fixture.close();
    }
  });

  it('publishes V2 steering capabilities and delivers active-turn pending rows as delivery=steer through the real runner config', async () => {
    vi.stubEnv('HAPPIER_OPENCODE_BACKEND_MODE', 'server');
    const fixture = await createManagedOpenCodeClientFixture();
    const streams: ReturnType<typeof createOpenCodeSseResponse>[] = [];
    const promptPayloads: Array<Record<string, unknown>> = [];
    const blockedDeliveries: Array<{ localIds?: readonly string[] | null; reason: string; providerEffect?: string }> = [];
    const sessionMessages: Array<Record<string, unknown>> = [];
    const registeredMcpNames = new Set<string>();
    let currentAgentState: AgentState = {};
    let steerAvailabilityWriteFailed = false;
    let connectionListener: ((state: ManagedConnectionState) => void) | undefined;
    let userMessageHandler: ((msg: UserMessage, info?: { pendingProviderAction?: 'send' | 'steer' | 'interrupt_and_send'; pendingRequestedAction?: unknown }) => void | Promise<void>) | undefined;
    let notifyPendingWake: (() => void) | undefined;
    const queuedPendingRows: Array<{ localId: string; text: string; action: 'steer' | 'send' | 'interrupt_and_send' }> = [];
    let interruptRequests = 0;
    let interruptAvailable = false;

    // Mock only the external OpenCode HTTP/SSE transport boundary.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === '/global/health') return new Response('{}', { status: 404 });
      if (url.pathname === '/api/health') return Response.json({ healthy: true, version: '2.5.1' });
      if (url.pathname === '/api/plugin') return Response.json({ data: [{ id: 'core' }] });
      if (url.pathname === '/api/session' && init?.method === 'POST') {
        return Response.json({ data: { id: 'ses_v2_steer', directory: fixture.homeDir } });
      }
      if (url.pathname === '/api/event') {
        const stream = createOpenCodeSseResponse(init?.signal);
        streams.push(stream);
        stream.send({ type: 'server.connected', data: {} });
        return stream.response;
      }
      if (url.pathname.startsWith('/api/experimental/mcp/') && init?.method === 'PUT') {
        const name = decodeURIComponent(url.pathname.slice('/api/experimental/mcp/'.length));
        if (name) registeredMcpNames.add(name);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/api/mcp') {
        return Response.json({
          data: [...registeredMcpNames].map((name) => ({ name, status: { status: 'connected' } })),
        });
      }
      if (url.pathname === '/api/config') return Response.json({ data: {} });
      if (url.pathname === '/api/provider') return Response.json({ data: [] });
      if (url.pathname === '/api/agent') return Response.json({ data: [{ id: 'build', name: 'build' }] });
      if (url.pathname === '/api/command' || url.pathname === '/api/skill') return Response.json({ data: [] });
      if (url.pathname === '/api/session/ses_v2_steer/message' && (!init?.method || init.method === 'GET')) {
        return Response.json({ data: sessionMessages });
      }
      if (url.pathname === '/api/session/ses_v2_steer/prompt' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        promptPayloads.push(body);
        const userId = typeof body.id === 'string' ? body.id : `msg_u_${promptPayloads.length}`;
        const text = typeof body.text === 'string' ? body.text : '';
        sessionMessages.push({
          info: { id: userId, role: 'user', sessionID: 'ses_v2_steer', time: { created: Date.now() } },
          parts: [{ type: 'text', text }],
        });
        if (text === 'steer with a lost receipt') throw new TypeError('fetch failed');
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/api/permission/perm_v2_1/reply' && init?.method === 'POST') {
        return Response.json({ data: true });
      }
      if (url.pathname === '/api/session/ses_v2_steer/interrupt' && init?.method === 'POST') {
        interruptRequests += 1;
        return new Response(null, { status: interruptAvailable ? 204 : 503 });
      }
      return Response.json({ data: [] });
    });

    const session = createMutableApiSessionClientFixture({
      metadata: createTestMetadata({ flavor: 'opencode', path: fixture.homeDir }),
      overrides: {
        sendSessionEvent: () => {},
        onUserMessage: (cb) => {
          userMessageHandler = cb as typeof userMessageHandler;
        },
        subscribeToSessionConnectionState: (listener) => {
          connectionListener = listener;
          return () => { connectionListener = undefined; };
        },
        updateAgentState: async (updater) => {
          const next = updater(currentAgentState);
          if (!steerAvailabilityWriteFailed && next.capabilities?.inFlightSteerAvailable) {
            steerAvailabilityWriteFailed = true;
            throw new Error('session connection lost before availability was published');
          }
          currentAgentState = next;
        },
        getAgentStateSnapshot: () => currentAgentState,
        blockPendingMessageDelivery: async (params) => {
          blockedDeliveries.push(params);
          return true;
        },
        waitForPendingEligibilityUpdate: async (signal) => {
          if (queuedPendingRows.length > 0) return true;
          return await new Promise<boolean>((resolve) => {
            if (signal?.aborted) {
              resolve(false);
              return;
            }
            const onAbort = () => {
              notifyPendingWake = undefined;
              resolve(false);
            };
            notifyPendingWake = () => {
              signal?.removeEventListener('abort', onAbort);
              notifyPendingWake = undefined;
              resolve(true);
            };
            signal?.addEventListener('abort', onAbort, { once: true });
          });
        },
        materializeNextPendingMessageSafely: async () => {
          const next = queuedPendingRows.shift();
          if (!next) return { type: 'no_pending' as const };
          await userMessageHandler?.(
            {
              role: 'user',
              content: { type: 'text', text: next.text },
              localId: next.localId,
              meta: {},
            } as UserMessage,
            {
              pendingProviderAction: next.action,
              pendingRequestedAction: { v: 1, kind: next.action === 'interrupt_and_send' ? 'send_now' : 'steer_if_active' },
            },
          );
          return {
            type: 'materialized' as const,
            localId: next.localId,
            seq: 1,
            content: { type: 'text', text: next.text },
          };
        },
      },
    });
    session.ensureMetadataSnapshot = async () => session.getMetadataSnapshot();

    const config = createOpenCodeProviderConfig({
      credentials: { token: 'fixture', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      startedBy: 'daemon',
    });

    const queue = new MessageQueue2<{ permissionMode: PermissionMode; appendSystemPrompt?: string | null }, PermissionModeQueuedPrompt>(
      (mode) => mode.permissionMode,
    );
    let currentPermissionMode: PermissionMode = 'default';
    let runtimeRef: ReturnType<typeof config.createRuntime> | null = null;
    const consumer = createSessionProviderInputConsumer({
      session,
      messageQueue: queue,
      resolveActiveTurnSteerability: () => resolveRuntimeAwarePendingForegroundSteerability({
        hasActiveProviderTurn: runtimeRef?.isTurnInFlight?.() === true,
        canSteerPrompt: (runtimeRef as { canSteerPrompt?: () => boolean } | null)?.canSteerPrompt?.() === true
          && typeof runtimeRef?.steerPrompt === 'function',
      }),
    });
    registerPermissionModeMessageQueueBinding({
      session,
      queue,
      getCurrentPermissionMode: () => currentPermissionMode,
      setCurrentPermissionMode: (mode) => {
        if (mode) currentPermissionMode = mode;
      },
      inFlightSteer: {
        isTurnInFlight: () => runtimeRef?.isTurnInFlight?.() === true,
        supportsInFlightSteer: () => runtimeRef?.supportsInFlightSteer?.() === true,
        canSteerPrompt: () => (runtimeRef as { canSteerPrompt?: () => boolean } | null)?.canSteerPrompt?.() === true,
        cancelActiveTurn: async () => { await runtimeRef!.cancelActiveTurnForInterrupt!(); },
        steerText: async (text, identity, callbacks) => {
          await runtimeRef!.steerPrompt!(text, {
            ...(identity ?? {}),
            onProviderPromptAccepted: callbacks?.onProviderPromptAccepted,
          });
        },
      },
    });

    const runtime = config.createRuntime({
      directory: fixture.homeDir,
      metadata: session.getMetadataSnapshot()!,
      machineId: 'fixture-machine',
      session,
      messageBuffer: new MessageBuffer(),
      mcpServers: { happier: { command: 'node', args: ['happier-mcp.mjs'] } },
      permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[v2-steer-test]' }),
      getPermissionMode: () => currentPermissionMode,
      getAbortSignal: () => new AbortController().signal,
      setThinking: () => {},
      memoryRecallGuidanceEnabled: false,
      toolDelivery: 'native_mcp',
      processEnv: { ...process.env, HAPPIER_OPENCODE_SERVER_STATUS_POLL_ENABLED: '0' },
      providerInputConsumer: consumer,
      turnAssistantPreviewTracker: createTurnAssistantPreviewTracker(),
      requestRunnerTermination: () => {},
    });
    runtimeRef = runtime;

    try {
      await fixture.createClient({ directory: fixture.homeDir, messageBuffer: new MessageBuffer() });
      await fixture.publish();
      await runtime.startOrLoad({});
      await config.onAfterStart?.({
        session,
        runtime,
        initialControlsApplied: true,
        prepareLocalAttachment: async () => true,
      });

      await vi.waitFor(() => {
        expect(currentAgentState.capabilities).toMatchObject({
          askUserQuestionAnswersInPermission: true,
          inFlightSteerSupported: true,
          inFlightSteerAvailable: false,
          inFlightSteerUnavailableReason: 'unsafe_window',
        });
      });

      runtime.beginTurn();
      const promptPromise = (runtime as unknown as {
        sendPromptWithMeta: (params: { text: string; localId: string }) => Promise<void>;
      }).sendPromptWithMeta({ text: 'initial long task', localId: 'local-v2-u1' });
      void promptPromise.catch(() => undefined);

      await expect.poll(() => steerAvailabilityWriteFailed).toBe(true);
      expect(currentAgentState.capabilities?.inFlightSteerAvailable).toBe(false);
      connectionListener?.({
        phase: 'online', reason: 'initial_connect', attempt: 1, nextRetryAt: null,
        lastConnectedAt: Date.now(), lastDisconnectedAt: Date.now(), lastErrorMessage: null,
      });
      await vi.waitFor(() => {
        expect(promptPayloads).toHaveLength(1);
        expect(currentAgentState.capabilities).toMatchObject({
          inFlightSteerSupported: true,
          inFlightSteerAvailable: true,
          inFlightSteerUnavailableReason: null,
        });
      });

      // A pending message arriving during the active turn is pumped and delivered with delivery="steer".
      queuedPendingRows.push({ localId: 'local-v2-steer-1', text: 'adjust plan mid-turn', action: 'steer' });
      notifyPendingWake?.();

      await vi.waitFor(() => {
        expect(promptPayloads).toHaveLength(2);
      });
      expect(promptPayloads[1]).toMatchObject({
        delivery: 'steer',
        text: 'adjust plan mid-turn',
      });

      queuedPendingRows.push({ localId: 'local-v2-uncertain', text: 'steer with a lost receipt', action: 'steer' });
      notifyPendingWake?.();
      await vi.waitFor(() => {
        expect(blockedDeliveries).toContainEqual({
          localIds: ['local-v2-uncertain'],
          reason: 'delivery_outcome_uncertain',
        });
      });
      expect(promptPayloads.map((body) => body.text)).toEqual([
        'initial long task', 'adjust plan mid-turn', 'steer with a lost receipt',
      ]);
      expect(queue.size()).toBe(0);

      // Opening a permission prompt pauses steerability and rejects/blocks unsafe-window conditional steer.
      streams[0]!.send({
        type: 'permission.asked',
        data: {
          id: 'perm_v2_1',
          sessionID: 'ses_v2_steer',
          action: 'bash',
          resources: ['ls'],
          save: [],
          metadata: {},
        },
      });
      await vi.waitFor(() => {
        expect(currentAgentState.capabilities).toMatchObject({
          inFlightSteerSupported: true,
          inFlightSteerAvailable: false,
          inFlightSteerUnavailableReason: 'unsafe_window',
        });
      });

      await userMessageHandler?.(
        {
          role: 'user',
          content: { type: 'text', text: 'steer during permission' },
          localId: 'local-v2-blocked-perm',
          meta: {},
        } as UserMessage,
        {
          pendingProviderAction: 'steer',
          pendingRequestedAction: { v: 1, kind: 'steer_if_active' },
        },
      );
      await vi.waitFor(() => {
        expect(blockedDeliveries).toContainEqual({
          localIds: ['local-v2-blocked-perm'],
          reason: 'steering_unavailable',
          providerEffect: 'none',
        });
      });

      queuedPendingRows.push({ localId: 'local-v2-interrupt-unconfirmed', text: 'Replace the task', action: 'interrupt_and_send' });
      notifyPendingWake?.();
      await vi.waitFor(() => {
        expect(interruptRequests).toBe(1);
        expect(blockedDeliveries).toContainEqual({
          localIds: ['local-v2-interrupt-unconfirmed'],
          reason: 'provider_rejected_before_acceptance',
        });
      });
      expect(runtime.isTurnInFlight?.()).toBe(true);
      expect(queue.size()).toBe(0);

      interruptAvailable = true;
      queuedPendingRows.push({ localId: 'local-v2-interrupt', text: 'Replace the task', action: 'interrupt_and_send' });
      notifyPendingWake?.();
      await vi.waitFor(() => {
        expect(interruptRequests).toBe(2);
        expect(queue.size()).toBe(1);
      });
      await promptPromise.catch(() => undefined);
    } finally {
      await runtime.reset();
      await config.onDispose?.({ session, runtime });
      for (const stream of streams) stream.close();
      await consumer.closeProviderInputAdmissionAndWaitForDispatches();
      await fixture.close();
    }
  });
});
