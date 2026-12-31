import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentBackend, AgentMessageHandler, SessionId } from '@/agent/core/AgentBackend';
import type { EphemeralExecutionRunTextPromptBackendFactory } from './runEphemeralExecutionRunTextPrompt';

const mockedConfiguration = vi.hoisted(() => ({
  executionRunsBoundedTimeoutMs: null as number | null,
}));

vi.mock('@/configuration', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/configuration')>();
  const configuration = new Proxy(original.configuration, {
    get(target, property, receiver) {
      if (property === 'executionRunsBoundedTimeoutMs') {
        return mockedConfiguration.executionRunsBoundedTimeoutMs;
      }
      return Reflect.get(target, property, receiver);
    },
  });
  return {
    ...original,
    configuration,
  };
});

describe('runEphemeralExecutionRunTextPrompt', () => {
  afterEach(() => {
    mockedConfiguration.executionRunsBoundedTimeoutMs = null;
    vi.resetModules();
  });

  it('runs a single-turn ephemeral execution run and returns collected model output', async () => {
    mockedConfiguration.executionRunsBoundedTimeoutMs = 9_999;
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');

    const handlers = new Set<AgentMessageHandler>();
    let observedIntent: string | null = null;
    let observedRetention: string | null = null;
    let observedBackendTarget: unknown = null;
    const waitTimeouts: Array<number | null | undefined> = [];

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: 'vendor-sess-1' };
      },
      async sendPrompt(_sessionId: string, _prompt: string): Promise<void> {
        for (const handler of handlers) {
          handler({ type: 'model-output', fullText: 'OK' });
        }
      },
      async cancel(): Promise<void> {},
      onMessage(handler: AgentMessageHandler): void {
        handlers.add(handler);
      },
      async waitForResponseComplete(timeoutMs?: number | null): Promise<void> {
        waitTimeouts.push(timeoutMs);
      },
      async dispose(): Promise<void> {},
    };

    const out = await runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-123',
      backendId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      modelId: 'default',
      permissionMode: 'no_tools',
      intent: 'replay_summary',
      prompt: 'Return OK',
      createBackend: ((opts) => {
        observedIntent = opts.start.intent;
        observedRetention = opts.start.retentionPolicy;
        observedBackendTarget = opts.backendTarget ?? null;
        return backend;
      }) satisfies EphemeralExecutionRunTextPromptBackendFactory,
      timeoutMs: 1234,
    });

    expect(out).toBe('OK');
    expect(observedIntent).toBe('replay_summary');
    expect(observedRetention).toBe('ephemeral');
    expect(observedBackendTarget).toEqual({ kind: 'builtInAgent', agentId: 'claude' });
    expect(waitTimeouts).toEqual([1234]);
  });

  it('applies session configuration before sending the prompt', async () => {
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');

    const handlers = new Set<AgentMessageHandler>();
    const events: string[] = [];

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        events.push('start');
        return { sessionId: 'vendor-sess-1' };
      },
      async sendPrompt(_sessionId: string, _prompt: string): Promise<void> {
        events.push('send');
        for (const handler of handlers) {
          handler({ type: 'model-output', fullText: 'OK' });
        }
      },
      async cancel(): Promise<void> {},
      onMessage(handler: AgentMessageHandler): void {
        handlers.add(handler);
      },
      async waitForResponseComplete(): Promise<void> {},
      async dispose(): Promise<void> {},
    };

    const out = await runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-123',
      backendId: 'customAcp',
      permissionMode: 'no_tools',
      intent: 'replay_summary',
      prompt: 'Return OK',
      createBackend: (() => backend) satisfies EphemeralExecutionRunTextPromptBackendFactory,
      configureSession: async (sessionId) => {
        events.push(`configure:${sessionId}`);
      },
    });

    expect(out).toBe('OK');
    expect(events).toEqual(['start', 'configure:vendor-sess-1', 'send']);
  });

  it('falls back to the configured execution-run timeout when timeoutMs is omitted', async () => {
    mockedConfiguration.executionRunsBoundedTimeoutMs = 4_321;
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');

    const handlers = new Set<AgentMessageHandler>();
    const waitTimeouts: Array<number | null | undefined> = [];

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: 'vendor-sess-1' };
      },
      async sendPrompt(): Promise<void> {
        for (const handler of handlers) {
          handler({ type: 'model-output', fullText: 'OK' });
        }
      },
      async cancel(): Promise<void> {},
      onMessage(handler: AgentMessageHandler): void {
        handlers.add(handler);
      },
      async waitForResponseComplete(timeoutMs?: number | null): Promise<void> {
        waitTimeouts.push(timeoutMs);
      },
      async dispose(): Promise<void> {},
    };

    const out = await runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-123',
      backendId: 'claude',
      permissionMode: 'no_tools',
      intent: 'memory_hints',
      prompt: 'Return OK',
      createBackend: (() => backend) satisfies EphemeralExecutionRunTextPromptBackendFactory,
    });

    expect(out).toBe('OK');
    expect(waitTimeouts).toEqual([4_321]);
  });

  it('rejects when a one-shot turn returns a classified warning line or refused outcome', async () => {
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');
    const { classifyAgyAssistantTurnFailure } = await import('@/backends/agy/connectedServices/classifyAgyRuntimeFailure');

    const makeBackend = (text: string, outcome: Awaited<ReturnType<NonNullable<AgentBackend['waitForResponseComplete']>>>): AgentBackend => {
      const handlers = new Set<AgentMessageHandler>();
      return {
        async startSession(): Promise<{ sessionId: SessionId }> { return { sessionId: 'vendor-sess-fail' }; },
        async sendPrompt(): Promise<void> {
          for (const handler of handlers) handler({ type: 'model-output', textDelta: text });
        },
        async cancel(): Promise<void> {},
        onMessage(handler: AgentMessageHandler): void { handlers.add(handler); },
        async waitForResponseComplete() { return outcome; },
        classifyAssistantTurnFailure: (input) => classifyAgyAssistantTurnFailure({
          ...input,
          stopReason: (input.stopReason ?? null) as any,
          processEnv: {},
        }),
        async dispose(): Promise<void> {},
      };
    };

    await expect(runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-fail-1',
      backendId: 'agy',
      permissionMode: 'no_tools',
      intent: 'replay_summary',
      prompt: 'Summarize',
      createBackend: () => makeBackend('\n⚠ Verification required\n', { kind: 'completed', stopReason: 'end_turn' }),
    })).rejects.toThrow(/Verification required/);

    await expect(runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-fail-2',
      backendId: 'agy',
      permissionMode: 'no_tools',
      intent: 'replay_summary',
      prompt: 'Summarize',
      createBackend: () => makeBackend('', { kind: 'refused', stopReason: 'refusal' }),
    })).rejects.toThrow(/quota|refused/i);

    await expect(runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-notice-ok',
      backendId: 'agy',
      permissionMode: 'no_tools',
      intent: 'replay_summary',
      prompt: 'Summarize',
      createBackend: () => makeBackend(
        'Summary text.\n⚠ The docs plugin needs you to sign in. Open /plugin to sign in.',
        { kind: 'completed', stopReason: 'end_turn' },
      ),
    })).resolves.toBe('Summary text.\n⚠ The docs plugin needs you to sign in. Open /plugin to sign in.');
  });

  it('clears lastModelOutputText across a segment boundary so a prior warning does not fail an empty final segment', async () => {
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');
    const { classifyAgyAssistantTurnFailure } = await import('@/backends/agy/connectedServices/classifyAgyRuntimeFailure');
    const handlers = new Set<AgentMessageHandler>();
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> { return { sessionId: 'vendor-sess-seg' }; },
      async sendPrompt(): Promise<void> {
        for (const handler of handlers) {
          handler({ type: 'model-output', textDelta: '\n⚠ Verification required\n' });
          handler({ type: 'tool-call', toolName: 'read', args: {}, callId: 'tool_seg_1' });
        }
      },
      async cancel(): Promise<void> {},
      onMessage(handler: AgentMessageHandler): void { handlers.add(handler); },
      async waitForResponseComplete() { return { kind: 'completed', stopReason: 'end_turn' }; },
      classifyAssistantTurnFailure: (input) => classifyAgyAssistantTurnFailure({
        ...input,
        stopReason: (input.stopReason ?? null) as any,
        processEnv: {},
      }),
      async dispose(): Promise<void> {},
    };

    await expect(runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-seg-boundary',
      backendId: 'agy',
      permissionMode: 'no_tools',
      intent: 'replay_summary',
      prompt: 'Summarize',
      createBackend: () => backend,
    })).resolves.toBe('⚠ Verification required');
  });
});
