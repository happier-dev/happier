import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { logger } from '@/ui/logger';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import type { SessionTurnMutationV1 } from '@/api/session/mutations/sessionMutationTypes';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';

import { createTestAcpRuntime as createAcpRuntime } from '@/testkit/backends/acpRuntime';
import { createFakeAcpRuntimeBackend } from '@/testkit/backends/acpRuntimeBackend';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { createBasicSessionClientWithOverrides } from '@/testkit/backends/sessionFixtures';
import { AcpPromptSubmissionPhaseError } from '@/agent/acp/AcpBackend';
import { ProviderPromptSubmissionRejectedBeforeEffectError } from '@/agent/runtime/providerPromptSubmission';
import { PiRpcBackend } from '@/backends/pi/rpc/PiRpcBackend';
import { createPiBackend } from '@/backends/pi/acp/backend';

function createDeferred(): Readonly<{ promise: Promise<void>; resolve: () => void }> {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('createAcpRuntime (status error surfacing)', () => {
  it('records failed recovery-hook delivery through the default file diagnostic without leaking its error', async () => {
    const fileSink = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'hook-diagnostic-session' });
    const mutations: SessionTurnMutationV1[] = [];
    const lifecycle = createSessionTurnLifecycle({ sessionId: 'hook-diagnostic-session',
      enqueueSessionTurn: async (mutation) => { mutations.push(mutation); } });
    const runtime = createAcpRuntime({ provider: 'codex', directory: '/tmp',
      session: { ...createBasicSessionClientWithOverrides(), sessionTurnLifecycle: lifecycle },
      messageBuffer: new MessageBuffer(), mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {}, ensureBackend: async () => backend,
      // Failed filesystem delivery is a genuine hook output boundary, not a mocked runtime owner.
      hooks: { onTurnFailure: async () => { await readFile(join(tmpdir(), `private-recovery-${randomUUID()}`)); } },
    });
    await runtime.startOrLoad({});
    await lifecycle.beginTurn({ provider: 'codex' });
    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'error', detail: 'provider failed' });
    await expect.poll(() => fileSink.mock.calls.some(([message]) => String(message).includes('accepted_turn_failure_report_unavailable'))).toBe(true);
    expect(JSON.stringify(fileSink.mock.calls)).not.toContain('private-recovery-');
    expect(mutations.filter((mutation) => mutation.action === 'fail')).toHaveLength(1);
    await runtime.reset();
  });

  afterEach(() => {
    delete process.env.HAPPIER_ACP_FAILURE_TRACE;
    vi.restoreAllMocks();
  });

  it('surfaces an unresolved Pi launch before any provider session exists', async () => {
    const sent: ACPMessageData[] = [];
    const mutations: SessionTurnMutationV1[] = [];
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'happy-session-1',
      createId: () => 'pi-startup-turn',
      now: () => 123,
      enqueueSessionTurn: async (mutation) => { mutations.push(mutation); },
    });
    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: {
        ...createBasicSessionClientWithOverrides({ sendAgentMessage: (_provider, body) => sent.push(body) }),
        sessionTurnLifecycle,
      },
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => createPiBackend({
        cwd: '/tmp',
        env: { HAPPIER_PI_PATH: '/missing-private-path/sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/pi' },
      }),
    });
    runtime.beginTurn();
    const error = await runtime.startOrLoad({}).then(() => null, (error: unknown) => error);
    expect(error).toBeInstanceOf(ReferenceError);
    await runtime.failTurn(error);
    expect(sent).toContainEqual(expect.objectContaining({
      type: 'turn_failed',
      issue: expect.objectContaining({
        source: 'dependency_failure',
        code: 'provider_cli_not_found',
        sanitizedPreview: expect.stringContaining('HAPPIER_PI_PATH'),
      }),
    }));
    expect(mutations).toContainEqual(expect.objectContaining({
      action: 'fail',
      issue: expect.objectContaining({ code: 'provider_cli_not_found' }),
    }));
    expect(JSON.stringify({ sent, mutations })).not.toContain('/missing-private-path');
    expect(JSON.stringify({ sent, mutations })).not.toContain('after prompt acceptance');
  });

  it('surfaces non-abort status:error as sanitized primary-session failure', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });

    const sent: ACPMessageData[] = [];
    const failedTurns: unknown[] = [];
    const session = {
      ...createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => {
          sent.push(body);
        },
      }),
      sessionTurnLifecycle: {
        beginTurn: async () => ({ turnId: 'session-turn-1' }),
        attachProviderTurnId: async () => {},
        appendTranscriptAnchors: async () => {},
        completeTurn: async () => {},
        failTurn: async (record: unknown) => {
          failedTurns.push(record);
        },
        cancelTurn: async () => {},
        endSession: async () => {},
        markRollbackEligible: async () => {},
        markRolledBack: async () => {},
        touchActiveTurn: async () => {},
        hasActiveTurn: () => false,
        observeProviderTurnEvent: () => {},
      },
    };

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

    await runtime.startOrLoad({});
    runtime.beginTurn();

    backend.emit({ type: 'status', status: 'error', detail: 'Model not found.' } satisfies AgentMessage);
    await Promise.resolve();
    await Promise.resolve();

    expect(sent.some((msg) => msg.type === 'message' && msg.message.includes('Model not found'))).toBe(false);
    await expect.poll(() => sent.some((msg) => msg.type === 'turn_failed')).toBe(true);
    const turnFailed = sent.find((msg) => msg.type === 'turn_failed');
    expect(turnFailed).toEqual(expect.objectContaining({
      type: 'turn_failed',
      issue: expect.objectContaining({
        source: 'provider_status_error',
        sanitizedPreview: 'The requested model is not available. Choose another model and try again.',
      }),
    }));
    expect(sent.some((msg) => msg.type === 'turn_aborted')).toBe(false);
    expect(failedTurns).toEqual([
      expect.objectContaining({
        provider: 'pi',
        issue: expect.objectContaining({
          source: 'provider_status_error',
          sanitizedPreview: 'The requested model is not available. Choose another model and try again.',
        }),
      }),
    ]);
    expect(JSON.stringify(failedTurns)).not.toContain('Model not found');
  });

  it('flushes pending permission requests on status:error', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const flushReasons: string[] = [];

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides(),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: {
        ...createApprovedPermissionHandler(),
        abortPendingRequestsAndFlush: async (reason: string) => {
          flushReasons.push(reason);
        },
      },
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    backend.emit({ type: 'status', status: 'error', detail: 'Model not found.' } satisfies AgentMessage);
    await Promise.resolve();
    await Promise.resolve();

    expect(flushReasons).toEqual(['ACP runtime status:error']);
  });

  it('writes opt-in sanitized Pi ACP prompt-failure traces without raw error text', async () => {
    process.env.HAPPIER_ACP_FAILURE_TRACE = '1';
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const sent: ACPMessageData[] = [];

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => { sent.push(body); },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    await runtime.failTurn(new Error(
      'Provider session failed while handling sensitive prompt marker sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ));

    const tracePayloads = debugSpy.mock.calls
      .filter(([message]) => message === '[acp] prompt failure trace')
      .map(([, payload]) => payload);
    expect(tracePayloads).toEqual([
      expect.objectContaining({
        provider: 'pi',
        branch: 'surface_prompt_failure',
        cause: 'session_error',
        errorMessageKind: 'other',
        issueSource: 'provider_session_error',
        issueCode: 'provider_session_error',
        compatibilityMarkerSent: true,
      }),
    ]);

    expect(sent).toContainEqual(expect.objectContaining({
      type: 'turn_failed',
      issue: expect.objectContaining({ source: 'provider_session_error' }),
    }));
    const serialized = JSON.stringify({ tracePayloads, sent });
    expect(serialized).not.toContain('sensitive prompt marker');
    expect(serialized).not.toContain('sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(serialized).not.toContain('Provider session failed while handling');
  });

  it('normalizes exact generic Pi prompt failures after prompt acceptance to a Pi diagnostic', async () => {
    process.env.HAPPIER_ACP_FAILURE_TRACE = '1';
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const sent: ACPMessageData[] = [];
    const mutations: SessionTurnMutationV1[] = [];
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'happy-session-1',
      createId: () => 'pi-acp-turn-1',
      now: () => 123,
      enqueueSessionTurn: async (mutation) => {
        mutations.push(mutation);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: {
        ...createBasicSessionClientWithOverrides({
          sendAgentMessage: (_provider, body) => {
            sent.push(body);
          },
        }),
        sessionTurnLifecycle,
      },
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    await runtime.failTurn(new Error('Provider session failed'));

    expect(sent).toContainEqual(expect.objectContaining({
      type: 'turn_failed',
      issue: expect.objectContaining({
        provider: 'pi',
        source: 'provider_session_error',
        code: 'provider_session_error',
        sanitizedPreview: 'Pi provider reported provider session failure after prompt acceptance',
      }),
    }));
    expect(mutations).toEqual([
      expect.objectContaining({
        action: 'begin',
        provider: 'pi',
      }),
      expect.objectContaining({
        action: 'fail',
        provider: 'pi',
        issue: expect.objectContaining({
          sanitizedPreview: 'Pi provider reported provider session failure after prompt acceptance',
        }),
      }),
    ]);
    const tracePayloads = debugSpy.mock.calls
      .filter(([message]) => message === '[acp] prompt failure trace')
      .map(([, payload]) => payload);
    expect(tracePayloads).toEqual([
      expect.objectContaining({
        provider: 'pi',
        branch: 'surface_prompt_failure',
        errorMessageKind: 'generic_provider_session_failed',
        issuePreviewKind: 'pi_provider_diagnostic',
        compatibilityMarkerSent: true,
      }),
    ]);
  });

  it('preserves a Pi broker readiness failure before provider send through the ACP failure surface', async () => {
    const backend = new PiRpcBackend({
      cwd: '/tmp',
      command: process.execPath,
      args: [],
      env: {},
    });
    const providerCommands: string[] = [];
    const brokerHarness = backend as unknown as {
      connectedBrokerPreflight: Promise<
        | Readonly<{ ready: true }>
        | Readonly<{ ready: false; reason: string }>
      > | null;
      ensureProcess: () => Promise<void>;
      sendCommand: (command: Readonly<{ type: string }>) => Promise<unknown>;
    };
    brokerHarness.ensureProcess = async () => {};
    brokerHarness.sendCommand = async (command) => {
      providerCommands.push(command.type);
      if (command.type === 'get_state') {
        return {
          type: 'response',
          command: command.type,
          success: true,
          data: { sessionId: 'pi-broker-readiness-session' },
        };
      }
      return {
        type: 'response',
        command: command.type,
        success: true,
        data: command.type === 'get_available_models' ? { models: [] } : { commands: [] },
      };
    };
    brokerHarness.connectedBrokerPreflight = Promise.resolve({ ready: true });

    const sent: ACPMessageData[] = [];
    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => sent.push(body),
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    providerCommands.length = 0;
    brokerHarness.connectedBrokerPreflight = Promise.resolve({
      ready: false,
      reason: 'broker_extension_not_loaded',
    });
    runtime.beginTurn();

    const promptError = await runtime.sendPromptWithMeta({ text: 'hello' }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(promptError).not.toBeNull();
    await runtime.failTurn(promptError);

    expect(providerCommands).toEqual([]);
    expect(sent).toContainEqual(expect.objectContaining({
      type: 'turn_failed',
      issue: expect.objectContaining({
        provider: 'pi',
        source: 'dependency_failure',
        code: 'pi_broker_readiness_failure',
        sanitizedPreview: 'Pi connected-service broker was not ready before provider send',
      }),
    }));
    expect(JSON.stringify(sent)).not.toContain('after prompt acceptance');
    expect(JSON.stringify(sent)).not.toContain('broker_extension_not_loaded');
  });

  it('preserves a Pi provider failure through the live ACP submission wrapper chain', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const sent: ACPMessageData[] = [];
    const providerFailure = Object.assign(new Error(
      'Pi provider reported provider failure after prompt acceptance: code=provider_auth_failed, message=Credential [REDACTED] was rejected',
    ), {
      piProviderFailure: {
        classification: 'pi_provider_failure',
        code: 'provider_auth_failed',
        sanitizedPreview:
          'Pi provider reported provider failure after prompt acceptance: code=provider_auth_failed, message=Credential [REDACTED] was rejected',
      },
    });
    const wrapped = new ProviderPromptSubmissionRejectedBeforeEffectError(
      'provider_rejected_before_acceptance',
      new AcpPromptSubmissionPhaseError('rejected_before_effect', providerFailure),
    );
    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => sent.push(body),
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    await runtime.failTurn(wrapped);

    expect(sent).toContainEqual(expect.objectContaining({
      type: 'turn_failed',
      issue: expect.objectContaining({
        source: 'provider_session_error',
        code: 'provider_auth_failed',
        sanitizedPreview:
          'Pi provider reported provider failure after prompt acceptance: code=provider_auth_failed, message=Credential [REDACTED] was rejected',
      }),
    }));
  });

  it('normalizes generic surfaced Pi prompt failures with wrapper raw errors after prompt acceptance', async () => {
    process.env.HAPPIER_ACP_FAILURE_TRACE = '1';
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const sent: ACPMessageData[] = [];
    const mutations: SessionTurnMutationV1[] = [];
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'happy-session-1',
      createId: () => 'pi-acp-turn-wrapper',
      now: () => 123,
      enqueueSessionTurn: async (mutation) => {
        mutations.push(mutation);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: {
        ...createBasicSessionClientWithOverrides({
          sendAgentMessage: (_provider, body) => {
            sent.push(body);
          },
        }),
        sessionTurnLifecycle,
      },
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    await runtime.failTurn(new Error(
      'some wrapper text around Provider session failed that is not exact sk-proj-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    ));

    expect(sent).toContainEqual(expect.objectContaining({
      type: 'turn_failed',
      issue: expect.objectContaining({
        provider: 'pi',
        source: 'provider_session_error',
        code: 'provider_session_error',
        sanitizedPreview: 'Pi provider reported provider session failure after prompt acceptance',
      }),
    }));
    expect(mutations).toEqual([
      expect.objectContaining({
        action: 'begin',
        provider: 'pi',
      }),
      expect.objectContaining({
        action: 'fail',
        provider: 'pi',
        issue: expect.objectContaining({
          sanitizedPreview: 'Pi provider reported provider session failure after prompt acceptance',
        }),
      }),
    ]);

    const tracePayloads = debugSpy.mock.calls
      .filter(([message]) => message === '[acp] prompt failure trace')
      .map(([, payload]) => payload);
    expect(tracePayloads).toEqual([
      expect.objectContaining({
        provider: 'pi',
        branch: 'surface_prompt_failure',
        errorMessageKind: 'other',
        issuePreviewKind: 'pi_provider_diagnostic',
        compatibilityMarkerSent: true,
      }),
    ]);

    const serializedSurface = JSON.stringify({ sent, mutations, tracePayloads });
    expect(serializedSurface).not.toContain('some wrapper text around');
    expect(serializedSurface).not.toContain('sk-proj-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  });

  it('preserves Pi terminal failure diagnostics on the turn_failed issue marker', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const sent: ACPMessageData[] = [];

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: createBasicSessionClientWithOverrides({
        sendAgentMessage: (_provider, body) => {
          sent.push(body);
        },
      }),
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    backend.emit({
      type: 'status',
      status: 'error',
      detail: 'Pi provider reported assistant_message_end failed without details after prompt acceptance',
    } satisfies AgentMessage);

    await expect.poll(() => sent.find((msg) => msg.type === 'turn_failed')).toEqual(expect.objectContaining({
      type: 'turn_failed',
      issue: expect.objectContaining({
        provider: 'pi',
        source: 'provider_status_error',
        sanitizedPreview: 'Pi provider reported assistant_message_end failed without details after prompt acceptance',
      }),
    }));
  });

  it('does not surface typed cancellation status:error detail as a transcript message', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });

    const sent: ACPMessageData[] = [];
    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (_provider, body) => {
        sent.push(body);
      },
    });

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

    await runtime.startOrLoad({});
    runtime.beginTurn();

    backend.emit({
      type: 'status',
      status: 'error',
      detail: 'Error: OpenCode session aborted\n    at Object.cancel (/tmp/runtime.ts:10:1)',
      error: Object.assign(new Error('OpenCode session aborted'), { name: 'AbortError' }),
    } satisfies AgentMessage);
    await Promise.resolve();
    await Promise.resolve();

    expect(sent.some((msg) => msg.type === 'message' && msg.message.includes('OpenCode session aborted'))).toBe(false);
    expect(sent.some((msg) => msg.type === 'message' && msg.message.includes('at Object.cancel'))).toBe(false);
    await expect.poll(() => sent.some((msg) => msg.type === 'turn_aborted')).toBe(true);
  });

  it('opens and fails a lifecycle turn when status:error arrives before task_started', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const mutations: SessionTurnMutationV1[] = [];
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'happy-session-1',
      createId: () => 'turn-1',
      now: () => 123,
      enqueueSessionTurn: async (mutation) => {
        mutations.push(mutation);
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: {
        ...createBasicSessionClientWithOverrides(),
        sessionTurnLifecycle,
      },
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();

    backend.emit({ type: 'status', status: 'error', detail: 'Model not found.' } satisfies AgentMessage);
    await Promise.resolve();
    await Promise.resolve();

    await expect.poll(() => mutations).toEqual([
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
          source: 'provider_status_error',
        }),
      }),
    ]);
  });

  it('terminalizes the failed turn while delayed transcript settlement is pending', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const mutations: SessionTurnMutationV1[] = [];
    const published: ACPMessageData[] = [];
    const delayedAssistantCommit = createDeferred();
    let nextTurnId = 0;
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'happy-session-1',
      createId: () => `turn-${++nextTurnId}`,
      now: () => 123,
      enqueueSessionTurn: async (mutation) => {
        mutations.push(mutation);
      },
    });
    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (provider, body) => {
        published.push(body);
        const observed = sessionTurnLifecycle.observeAcpLifecycleMarker({ provider, body });
        void observed.pendingWrite;
      },
      sendAgentMessageCommitted: async (_provider, body) => {
        published.push(body);
        if (body.type === 'message' && body.message === 'turn one output') {
          await delayedAssistantCommit.promise;
        }
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: { ...session, sessionTurnLifecycle },
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' } satisfies AgentMessage);
    backend.emit({ type: 'model-output', textDelta: 'turn one output' } satisfies AgentMessage);
    backend.emit({ type: 'status', status: 'error', detail: 'Provider failed.' } satisfies AgentMessage);
    await expect.poll(() => published.some((body) => body.type === 'message')).toBe(true);

    await expect.poll(() => mutations.map((mutation) => mutation.action)).toEqual(['begin', 'fail']);
    expect(sessionTurnLifecycle.getActiveTurnId()).toBeNull();
    expect(published.some((body) => body.type === 'turn_failed')).toBe(false);

    // Start the next turn while the status-error flush is still awaiting the durable commit.
    // flushTurn itself must await settlement, so awaiting it here would deadlock this fixture.
    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' } satisfies AgentMessage);
    delayedAssistantCommit.resolve();

    await expect.poll(() => mutations.map((mutation) => mutation.action)).toEqual([
      'begin',
      'fail',
      'begin',
    ]);
    expect(mutations[0]?.turnId).toBe('session-turn:turn-1');
    expect(mutations[1]?.turnId).toBe('session-turn:turn-1');
    expect(mutations[2]?.turnId).toBe('session-turn:turn-2');
    expect(sessionTurnLifecycle.getActiveTurnId()).toBe('session-turn:turn-2');
    await expect.poll(() => published.find((body) => body.type === 'turn_failed')).toEqual(expect.objectContaining({
      type: 'turn_failed',
      id: mutations[0]?.providerTurnId,
    }));
  });

  it('terminalizes an aborted turn while delayed transcript settlement is pending', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const mutations: SessionTurnMutationV1[] = [];
    const published: ACPMessageData[] = [];
    const delayedAssistantCommit = createDeferred();
    let nextTurnId = 0;
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'happy-session-1',
      createId: () => `turn-${++nextTurnId}`,
      now: () => 123,
      enqueueSessionTurn: async (mutation) => {
        mutations.push(mutation);
      },
    });
    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (provider, body) => {
        published.push(body);
        const observed = sessionTurnLifecycle.observeAcpLifecycleMarker({ provider, body });
        void observed.pendingWrite;
      },
      sendAgentMessageCommitted: async (_provider, body) => {
        published.push(body);
        if (body.type === 'message' && body.message === 'turn one output') {
          await delayedAssistantCommit.promise;
        }
      },
    });

    const runtime = createAcpRuntime({
      provider: 'opencode',
      directory: '/tmp',
      session: { ...session, sessionTurnLifecycle },
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' } satisfies AgentMessage);
    backend.emit({ type: 'model-output', textDelta: 'turn one output' } satisfies AgentMessage);
    backend.emit({
      type: 'status',
      status: 'error',
      detail: 'Error: OpenCode session aborted\n    at Object.cancel (/tmp/runtime.ts:10:1)',
      error: Object.assign(new Error('OpenCode session aborted'), { name: 'AbortError' }),
    } satisfies AgentMessage);
    await expect.poll(() => published.some((body) => body.type === 'message')).toBe(true);

    await expect.poll(() => mutations.map((mutation) => mutation.action)).toEqual(['begin', 'cancel']);
    expect(sessionTurnLifecycle.getActiveTurnId()).toBeNull();
    expect(published.some((body) => body.type === 'turn_aborted')).toBe(false);

    // Start the next turn while the status-error flush is still awaiting the durable commit.
    // flushTurn itself must await settlement, so awaiting it here would deadlock this fixture.
    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' } satisfies AgentMessage);
    delayedAssistantCommit.resolve();

    await expect.poll(() => mutations.map((mutation) => mutation.action)).toEqual([
      'begin',
      'cancel',
      'begin',
    ]);
    expect(mutations[0]?.turnId).toBe('session-turn:turn-1');
    expect(mutations[1]?.turnId).toBe('session-turn:turn-1');
    expect(mutations[2]?.turnId).toBe('session-turn:turn-2');
    expect(sessionTurnLifecycle.getActiveTurnId()).toBe('session-turn:turn-2');
    await expect.poll(() => published.find((body) => body.type === 'turn_aborted')).toEqual({
      type: 'turn_aborted',
      id: mutations[0]?.providerTurnId,
    });
  });

  it('terminalizes a prompt failure before a delayed transcript flush can admit the next turn', async () => {
    const backend = createFakeAcpRuntimeBackend({ sessionId: 'sess_main' });
    const mutations: SessionTurnMutationV1[] = [];
    const published: ACPMessageData[] = [];
    const delayedAssistantCommit = createDeferred();
    let nextTurnId = 0;
    const sessionTurnLifecycle = createSessionTurnLifecycle({
      sessionId: 'happy-session-1',
      createId: () => `turn-${++nextTurnId}`,
      now: () => 123,
      enqueueSessionTurn: async (mutation) => {
        mutations.push(mutation);
      },
    });
    const session = createBasicSessionClientWithOverrides({
      sendAgentMessage: (provider, body) => {
        published.push(body);
        const observed = sessionTurnLifecycle.observeAcpLifecycleMarker({ provider, body });
        void observed.pendingWrite;
      },
      sendAgentMessageCommitted: async (_provider, body) => {
        published.push(body);
        if (body.type === 'message' && body.message === 'turn one output') {
          await delayedAssistantCommit.promise;
        }
      },
    });

    const runtime = createAcpRuntime({
      provider: 'pi',
      directory: '/tmp',
      session: { ...session, sessionTurnLifecycle },
      messageBuffer: new MessageBuffer(),
      mcpServers: {},
      permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {},
      ensureBackend: async () => backend,
    });

    await runtime.startOrLoad({});
    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' } satisfies AgentMessage);
    backend.emit({ type: 'model-output', textDelta: 'turn one output' } satisfies AgentMessage);
    const failure = runtime.failTurn(new Error('Provider session failed'));
    await expect.poll(() => published.some((body) => body.type === 'message')).toBe(true);

    runtime.beginTurn();
    backend.emit({ type: 'status', status: 'running' } satisfies AgentMessage);
    delayedAssistantCommit.resolve();
    await failure;

    await expect.poll(() => mutations.map((mutation) => mutation.action)).toEqual([
      'begin',
      'fail',
      'begin',
    ]);
    expect(mutations[0]?.turnId).toBe('session-turn:turn-1');
    expect(mutations[1]?.turnId).toBe('session-turn:turn-1');
    expect(mutations[2]?.turnId).toBe('session-turn:turn-2');
    expect(sessionTurnLifecycle.getActiveTurnId()).toBe('session-turn:turn-2');
    expect(published).toContainEqual(expect.objectContaining({
      type: 'turn_failed',
      id: mutations[0]?.providerTurnId,
    }));
  });
});
