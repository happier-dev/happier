import { describe, expect, it, vi } from 'vitest';

import type { AgentBackend, AgentMessage, SessionId } from '@/agent/core/AgentBackend';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import type { FinishExecutionRun } from '@/agent/executionRuns/runtime/executionRunFinishRun';
import type { ExecutionRunState } from '@/agent/executionRuns/runtime/executionRunTypes';
import { finishExecutionRun } from './executionRunManager/finishExecutionRun';
import { createBackendControllerMessageHandler } from './createBackendControllerMessageHandler';

import { executeBoundedBackendRun } from './boundedBackendRun';

const mockedLogger = vi.hoisted(() => ({
  debug: vi.fn(),
}));

vi.mock('@/lib', () => ({
  logger: mockedLogger,
}));

vi.mock('@/ui/logger', async (importOriginal) => {
  const original = await importOriginal<any>();
  return { ...original, logger: mockedLogger };
});

function createBackendWithStuckFirstCompletion(): Readonly<{
  backend: AgentBackend;
  getSendPromptCount: () => number;
}> {
  const childSessionId: SessionId = 'child_session_1' as SessionId;
  let sendPromptCount = 0;
  let donePromise: Promise<void> = Promise.resolve();

  const backend: AgentBackend = {
    async startSession(): Promise<{ sessionId: SessionId }> {
      return { sessionId: childSessionId };
    },
    async sendPrompt(_sessionId: SessionId, _prompt: string): Promise<void> {
      sendPromptCount += 1;
      if (sendPromptCount === 1) {
        donePromise = new Promise<void>(() => {});
        return;
      }
      donePromise = new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
    },
    async cancel(_sessionId: SessionId): Promise<void> {},
    onMessage(): void {},
    async dispose(): Promise<void> {},
    async waitForResponseComplete(): Promise<void> {
      await donePromise;
    },
  };

  return { backend, getSendPromptCount: () => sendPromptCount };
}

function createBackendWithSlowCancel(args: Readonly<{ cancelDelayMs: number }>): Readonly<{
  backend: AgentBackend;
  getSendPromptCount: () => number;
}> {
  const childSessionId: SessionId = 'child_session_1' as SessionId;
  let sendPromptCount = 0;
  let donePromise: Promise<void> = Promise.resolve();

  const backend: AgentBackend = {
    async startSession(): Promise<{ sessionId: SessionId }> {
      return { sessionId: childSessionId };
    },
    async sendPrompt(_sessionId: SessionId, _prompt: string): Promise<void> {
      sendPromptCount += 1;
      if (sendPromptCount === 1) {
        donePromise = new Promise<void>(() => {});
        return;
      }
      donePromise = new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
    },
    async cancel(_sessionId: SessionId): Promise<void> {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, args.cancelDelayMs);
      });
    },
    onMessage(): void {},
    async dispose(): Promise<void> {},
    async waitForResponseComplete(): Promise<void> {
      await donePromise;
    },
  };

  return { backend, getSendPromptCount: () => sendPromptCount };
}

function createBackendWithBlockingSendPromptNoWaiter(): Readonly<{
  backend: AgentBackend;
  getSendPromptCount: () => number;
}> {
  const childSessionId: SessionId = 'child_session_1' as SessionId;
  let sendPromptCount = 0;
  let unblockFirstPrompt: (() => void) | null = null;

  const backend: AgentBackend = {
    async startSession(): Promise<{ sessionId: SessionId }> {
      return { sessionId: childSessionId };
    },
    async sendPrompt(_sessionId: SessionId, _prompt: string): Promise<void> {
      sendPromptCount += 1;
      if (sendPromptCount === 1) {
        await new Promise<void>((resolve) => {
          unblockFirstPrompt = resolve;
        });
        return;
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
    },
    async cancel(_sessionId: SessionId): Promise<void> {
      unblockFirstPrompt?.();
      unblockFirstPrompt = null;
    },
    onMessage(): void {},
    async dispose(): Promise<void> {},
  };

  return { backend, getSendPromptCount: () => sendPromptCount };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return await Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
    }),
  ]);
}

describe('executeBoundedBackendRun', () => {
  it('acks external cancel+send even if the canceled turn never completes', async () => {
    mockedLogger.debug.mockClear();
    const runId = 'run_test_1';
    const callId = 'subagent_run_test_1';
    const sidechainId = 'subagent_run_test_1';

    const { backend, getSendPromptCount } = createBackendWithStuckFirstCompletion();

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId: 'child_session_1' as SessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);

    let externalAckResolve!: () => void;
    let externalAckReject!: (e: Error) => void;
    const externalAck = new Promise<void>((resolve, reject) => {
      externalAckResolve = resolve;
      externalAckReject = reject;
    });

    ctrl.pendingExternalMessages.push({
      message: 'external message',
      delivery: 'interrupt',
      resolve: externalAckResolve,
      reject: externalAckReject,
    });

    const runPromise = executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_1',
        intent: 'memory_hints',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'start',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'claude',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun: () => {},
    });

    await withTimeout(externalAck, 250);
    await withTimeout(runPromise, 1_000);
    expect(getSendPromptCount()).toBe(2);
  });

  it('acks external cancel+send promptly even when cancel is slow', async () => {
    mockedLogger.debug.mockClear();
    const runId = 'run_test_slow_cancel_1';
    const callId = 'subagent_run_test_slow_cancel_1';
    const sidechainId = callId;

    const { backend, getSendPromptCount } = createBackendWithSlowCancel({ cancelDelayMs: 200 });

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId: 'child_session_1' as SessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);

    let externalAckResolve!: () => void;
    let externalAckReject!: (e: Error) => void;
    const externalAck = new Promise<void>((resolve, reject) => {
      externalAckResolve = resolve;
      externalAckReject = reject;
    });

    ctrl.pendingExternalMessages.push({
      message: 'external message',
      delivery: 'interrupt',
      resolve: externalAckResolve,
      reject: externalAckReject,
    });

    const runPromise = executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_1',
        intent: 'memory_hints',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'start',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'claude',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun: (() => {}) as FinishExecutionRun,
    });

    await withTimeout(externalAck, 100);
    await withTimeout(runPromise, 2_000);
    expect(getSendPromptCount()).toBe(2);
  });

  it('processes external cancel+send while sendPrompt is still in-flight (without waitForResponseComplete)', async () => {
    mockedLogger.debug.mockClear();
    const runId = 'run_test_blocking_send_1';
    const callId = 'subagent_run_test_blocking_send_1';
    const sidechainId = callId;

    const { backend, getSendPromptCount } = createBackendWithBlockingSendPromptNoWaiter();

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId: 'child_session_1' as SessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);

    let externalAckResolve!: () => void;
    let externalAckReject!: (e: Error) => void;
    const externalAck = new Promise<void>((resolve, reject) => {
      externalAckResolve = resolve;
      externalAckReject = reject;
    });

    ctrl.pendingExternalMessages.push({
      message: 'external message',
      delivery: 'interrupt',
      resolve: externalAckResolve,
      reject: externalAckReject,
    });

    const runPromise = executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_1',
        intent: 'memory_hints',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'start',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'claude',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun: (() => {}) as FinishExecutionRun,
    });

    await withTimeout(externalAck, 250);
    await withTimeout(runPromise, 2_000);
    expect(getSendPromptCount()).toBe(2);
  });

  it('acks external cancel+send before a slow replacement sendPrompt resolves', async () => {
    mockedLogger.debug.mockClear();
    const runId = 'run_test_slow_replacement_send_1';
    const callId = 'subagent_run_test_slow_replacement_send_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_slow_replacement_send_1' as SessionId;

    let sendPromptCount = 0;
    let unblockFirstPrompt: (() => void) | null = null;
    let donePromise: Promise<void> = Promise.resolve();

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(_sessionId: SessionId, _prompt: string): Promise<void> {
        sendPromptCount += 1;
        if (sendPromptCount === 1) {
          await new Promise<void>((resolve) => {
            unblockFirstPrompt = resolve;
          });
          return;
        }
        donePromise = new Promise<void>((resolve) => {
          setTimeout(resolve, 200);
        });
        await donePromise;
      },
      async cancel(_sessionId: SessionId): Promise<void> {
        unblockFirstPrompt?.();
        unblockFirstPrompt = null;
      },
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {
        await donePromise;
      },
    };

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);

    let externalAckResolve!: () => void;
    let externalAckReject!: (e: Error) => void;
    const externalAck = new Promise<void>((resolve, reject) => {
      externalAckResolve = resolve;
      externalAckReject = reject;
    });

    ctrl.pendingExternalMessages.push({
      message: 'external message',
      delivery: 'interrupt',
      resolve: externalAckResolve,
      reject: externalAckReject,
    });

    const runPromise = executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_1',
        intent: 'memory_hints',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'start',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'claude',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun: (() => {}) as FinishExecutionRun,
    });

    await withTimeout(externalAck, 50);
    await withTimeout(runPromise, 1_000);
    expect(sendPromptCount).toBe(2);
  });

  it('logs unexpected canceled turn completion errors (without surfacing them as unhandled rejections)', async () => {
    mockedLogger.debug.mockClear();

    const childSessionId: SessionId = 'child_session_1' as SessionId;
    let sendPromptCount = 0;
    let donePromise: Promise<void> = Promise.resolve();

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(_sessionId: SessionId, _prompt: string): Promise<void> {
        sendPromptCount += 1;
        if (sendPromptCount === 1) {
          donePromise = new Promise<void>((_resolve, reject) => {
            setTimeout(() => reject(new Error('unexpected failure')), 25);
          });
          return;
        }
        donePromise = new Promise<void>((resolve) => {
          setTimeout(resolve, 10);
        });
      },
      async cancel(_sessionId: SessionId): Promise<void> {},
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {
        await donePromise;
      },
    };

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([['run_test_2', ctrl]]);

    let externalAckResolve!: () => void;
    let externalAckReject!: (e: Error) => void;
    const externalAck = new Promise<void>((resolve, reject) => {
      externalAckResolve = resolve;
      externalAckReject = reject;
    });

    ctrl.pendingExternalMessages.push({
      message: 'external message',
      delivery: 'interrupt',
      resolve: externalAckResolve,
      reject: externalAckReject,
    });

    const runPromise = executeBoundedBackendRun({
      runId: 'run_test_2',
      callId: 'subagent_run_test_2',
      sidechainId: 'subagent_run_test_2',
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_1',
        intent: 'memory_hints',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'start',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'claude',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun: () => {},
    });

    await withTimeout(externalAck, 250);
    await withTimeout(runPromise, 1_000);

    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(mockedLogger.debug).toHaveBeenCalledWith(
      '[ExecutionRuns] canceled turn completion rejected (ignored)',
      expect.any(Error),
    );
  });

  it('repairs invalid delegate output with a single JSON-only retry', async () => {
    const runId = 'run_delegate_repair_1';
    const callId = 'subagent_run_delegate_repair_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_delegate_repair' as SessionId;

    const prompts: string[] = [];
    let sendPromptCount = 0;

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(_sessionId: SessionId, prompt: string): Promise<void> {
        prompts.push(prompt);
        sendPromptCount += 1;
        if (sendPromptCount === 1) {
          ctrl.buffer = 'I created the file pi-run-test.txt and printed its first line.';
          return;
        }
        ctrl.buffer = [
          '{',
          '  \"summary\": \"Ok\",',
          '  \"deliverables\": [{ \"id\": \"d1\", \"title\": \"pi-run-test.txt\" }]',
          '}',
        ].join('\n');
      },
      async cancel(_sessionId: SessionId): Promise<void> {},
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {},
    };

    ctrl = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);
    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_delegate_repair',
        intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'pi' },
        instructions: 'do the thing',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'pi',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Return ONLY valid JSON');
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({
        output: expect.objectContaining({ status: 'succeeded' }),
      }),
      expect.objectContaining({ kind: 'delegate_output.v1' }),
    );
  });

  it('keeps a Pi artifact segment when bounded completion receives a later acknowledgement segment', async () => {
    const runId = 'run_delegate_segment_artifact_1';
    const callId = 'subagent_run_delegate_segment_artifact_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_delegate_segment_artifact' as SessionId;
    const prompts: string[] = [];
    const acpMessages: ACPMessageData[] = [];
    let sendPromptCount = 0;
    let messageHandler: ((message: AgentMessage) => void) | null = null;

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(_sessionId: SessionId, prompt: string): Promise<void> {
        prompts.push(prompt);
        sendPromptCount += 1;
        if (sendPromptCount === 1) {
          messageHandler?.({ type: 'model-output', fullText: 'stale draft', fullTextScope: 'segment' });
          messageHandler?.({ type: 'model-output', fullText: 'artifact payload', fullTextScope: 'segment' });
          messageHandler?.({ type: 'tool-call', toolName: 'write', args: {}, callId: 'tool_1' });
          messageHandler?.({ type: 'tool-result', toolName: 'write', result: 'ok', callId: 'tool_1' });
          messageHandler?.({ type: 'model-output', fullText: 'Done', fullTextScope: 'segment' });
          return;
        }
        messageHandler?.({
          type: 'model-output',
          fullText: '{"summary":"Ok","deliverables":[{"id":"d1","title":"artifact payload"}]}',
          fullTextScope: 'turn',
        });
      },
      async cancel(_sessionId: SessionId): Promise<void> {},
      onMessage(handler): void {
        messageHandler = handler;
      },
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {},
    };

    ctrl = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);
    const runs = new Map<string, ExecutionRunState>([[runId, {
      runId,
      callId,
      sidechainId,
      sessionId: 'parent_session_delegate_segment_artifact',
      depth: 0,
      intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'pi' },
      backendId: 'pi',
      instructions: 'write the artifact',
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      status: 'running',
      startedAtMs: 0,
    }]]);
    const finishRun = vi.fn<FinishExecutionRun>((finishedRunId, next, toolResult, structuredMeta) => {
      finishExecutionRun({
        runId: finishedRunId,
        next,
        toolResult,
        structuredMeta,
        runs,
        controllers,
        budgetRegistry: null,
        parentProvider: 'pi',
        sendAcp: (_provider, body) => acpMessages.push(body),
        // Machine listing marker IO is outside the artifact/result contract under test.
        enqueueMarkerWrite: async () => {},
        terminalMarkerWritePromises: new Map(),
      });
    });
    messageHandler = createBackendControllerMessageHandler({
      ctrl,
      runId,
      sidechainId,
      intent: 'delegate',
      ioMode: 'request_response',
      sendAcp: (_provider, body) => acpMessages.push(body),
      parentProvider: 'pi',
      runs,
      backendSupportsResume: false,
      writeActivityMarker: async () => {},
      getNowMs: () => 1,
      isCurrentController: () => true,
    });

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_delegate_segment_artifact',
        intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'pi' },
        instructions: 'write the artifact',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: (_provider, body) => acpMessages.push(body),
      parentProvider: 'pi',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('artifact payloadDone');
    expect(prompts[1]).not.toContain('stale draft');
    expect(acpMessages).toContainEqual(expect.objectContaining({
      type: 'message',
      message: expect.stringContaining('artifact payload'),
      sidechainId,
    }));
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({ output: expect.objectContaining({ status: 'succeeded' }) }),
      expect.objectContaining({ kind: 'delegate_output.v1' }),
    );
    expect(acpMessages.filter((body) => body.type === 'message')).toEqual([
      expect.objectContaining({ type: 'message', message: 'artifact payloadDone', sidechainId }),
    ]);
    expect(runs.get(runId)).toMatchObject({
      status: 'succeeded',
      latestToolResult: {
        status: 'succeeded',
        runId,
        callId,
        sidechainId,
        deliverablesDigest: [{ id: 'd1', title: 'artifact payload' }],
      },
      structuredMeta: { kind: 'delegate_output.v1', payload: { deliverables: [{ id: 'd1', title: 'artifact payload' }] } },
    });
  });

  it('uses a repair prompt whose JSON example can be copied verbatim (delegate)', async () => {
    const runId = 'run_delegate_repair_copycat_1';
    const callId = 'subagent_run_delegate_repair_copycat_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_delegate_repair_copycat' as SessionId;

    const prompts: string[] = [];
    let sendPromptCount = 0;

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const extractFirstJsonObject = (prompt: string): string => {
      const start = prompt.indexOf('{');
      if (start < 0) return '';
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let i = start; i < prompt.length; i += 1) {
        const ch = prompt[i]!;
        if (inString) {
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === '\\\\') {
            escaped = true;
            continue;
          }
          if (ch === '"') {
            inString = false;
          }
          continue;
        }
        if (ch === '"') {
          inString = true;
          continue;
        }
        if (ch === '{') {
          depth += 1;
          continue;
        }
        if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            return prompt.slice(start, i + 1);
          }
        }
      }
      return '';
    };

    let ctrl!: ExecutionRunBackendController;
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(_sessionId: SessionId, prompt: string): Promise<void> {
        prompts.push(prompt);
        sendPromptCount += 1;
        if (sendPromptCount === 1) {
          ctrl.buffer = 'Here are the deliverables in prose, but not JSON.';
          return;
        }
        ctrl.buffer = extractFirstJsonObject(prompt);
      },
      async cancel(_sessionId: SessionId): Promise<void> {},
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {},
    };

    ctrl = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);
    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_delegate_repair_copycat',
        intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'pi' },
        instructions: 'delegate it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'pi',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Return ONLY valid JSON');
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({
        output: expect.objectContaining({ status: 'succeeded' }),
      }),
      expect.objectContaining({ kind: 'delegate_output.v1' }),
    );
  });

  it('uses a repair prompt that includes the full review finding contract', async () => {
    const runId = 'run_review_repair_schema_1';
    const callId = 'subagent_run_review_repair_schema_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_review_repair_schema' as SessionId;

    const prompts: string[] = [];
    let sendPromptCount = 0;

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(_sessionId: SessionId, prompt: string): Promise<void> {
        prompts.push(prompt);
        sendPromptCount += 1;
        if (sendPromptCount === 1) {
          ctrl.buffer = 'Here are findings in prose, but not valid JSON.';
          return;
        }

        const hasFullFindingContract =
          prompt.includes('"id": string')
          && prompt.includes('"title": string')
          && prompt.includes('"severity": "blocker"|"high"|"medium"|"low"|"nit"')
          && prompt.includes('"category": "correctness"|"security"|"performance"|"maintainability"|"testing"|"style"|"docs"');

        ctrl.buffer = hasFullFindingContract
          ? [
              '{',
              '  "summary": "Ok",',
              '  "findings": [',
              '    {',
              '      "id": "f1",',
              '      "title": "Prompt is ignored",',
              '      "severity": "medium",',
              '      "category": "correctness",',
              '      "summary": "The backend ignores the prompt parameter.",',
              '      "filePath": "apps/cli/src/agent/reviews/engines/coderabbit/CodeRabbitReviewBackend.ts",',
              '      "startLine": 137,',
              '      "endLine": 137',
              '    }',
              '  ]',
              '}',
            ].join('\n')
          : [
              '{',
              '  "summary": "Ok",',
              '  "findings": [',
              '    {',
              '      "severity": "medium",',
              '      "category": "correctness",',
              '      "summary": "Missing id/title because the repair prompt did not specify them."',
              '    }',
              '  ]',
              '}',
            ].join('\n');
      },
      async cancel(_sessionId: SessionId): Promise<void> {},
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {},
    };

    ctrl = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);
    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_review_repair_schema',
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
        instructions: 'review it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'opencode',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('return ONLY valid JSON');
    expect(prompts[1]).not.toContain('Do not run any tools.');
    expect(prompts[1]).toContain('If you have not yet inspected the workspace or gathered enough evidence');
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({
        output: expect.objectContaining({ status: 'succeeded' }),
      }),
      expect.objectContaining({ kind: 'review_findings.v2' }),
    );
  });

  it('does not pass the bounded timeout through to backend waitForResponseComplete', async () => {
    const runId = 'run_wait_timeout_1';
    const callId = 'subagent_run_wait_timeout_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_wait_timeout' as SessionId;
    const waitTimeouts: Array<number | null | undefined> = [];

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(): Promise<void> {
        ctrl.buffer = JSON.stringify({ findings: [], summary: 'ok' });
      },
      async cancel(): Promise<void> {},
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(timeoutMs?: number): Promise<void> {
        waitTimeouts.push(timeoutMs);
      },
    };

    ctrl = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_wait_timeout',
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'review it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers: new Map([[runId, ctrl]]),
      sendAcp: () => {},
      parentProvider: 'claude',
      getNowMs: () => 1,
      boundedTimeoutMs: 600_000,
      finishRun,
    });

    expect(waitTimeouts).toEqual([undefined]);
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({
        output: expect.objectContaining({ status: 'succeeded' }),
      }),
      expect.objectContaining({ kind: 'review_findings.v2' }),
    );
  });

  it('keeps waiting past the bounded timeout when backend liveness reports active work', async () => {
    const runId = 'run_liveness_active_1';
    const callId = 'subagent_run_liveness_active_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_liveness_active' as SessionId;
    const probeTurnLiveness = vi.fn(async () => ({
      active: true,
      reason: 'provider_turn_active',
    }));
    const cancel = vi.fn(async () => {});

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const backend: AgentBackend & {
      probeTurnLiveness: typeof probeTurnLiveness;
    } = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(): Promise<void> {
        ctrl.buffer = JSON.stringify({ findings: [], summary: 'ok' });
      },
      cancel,
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 30);
        });
      },
      probeTurnLiveness,
    };

    ctrl = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_liveness_active',
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
        instructions: 'review it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers: new Map([[runId, ctrl]]),
      sendAcp: () => {},
      parentProvider: 'opencode',
      getNowMs: () => 1,
      boundedTimeoutMs: 10,
      finishRun,
    });

    expect(probeTurnLiveness).toHaveBeenCalledWith(childSessionId);
    expect(cancel).not.toHaveBeenCalled();
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({
        output: expect.objectContaining({ status: 'succeeded' }),
      }),
      expect.objectContaining({ kind: 'review_findings.v2' }),
    );
  });

  it('times out when no backend liveness probe is available after the bounded timeout elapses', async () => {
    const runId = 'run_liveness_missing_1';
    const callId = 'subagent_run_liveness_missing_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_liveness_missing' as SessionId;
    const cancel = vi.fn(async () => {});

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(): Promise<void> {},
      cancel,
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {
        await new Promise<void>(() => {});
      },
    };

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const finishRun = vi.fn<FinishExecutionRun>();

    await expect(
      withTimeout(
        executeBoundedBackendRun({
          runId,
          callId,
          sidechainId,
          startedAtMs: 0,
          params: {
            sessionId: 'parent_session_liveness_missing',
            intent: 'review',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            instructions: 'review it',
            permissionMode: 'read_only',
            retentionPolicy: 'ephemeral',
            runClass: 'bounded',
            ioMode: 'request_response',
          },
          controllers: new Map([[runId, ctrl]]),
          sendAcp: () => {},
          parentProvider: 'claude',
          getNowMs: () => 1,
          boundedTimeoutMs: 10,
          finishRun,
        }),
        100,
      ),
    ).resolves.toBeUndefined();

    expect(cancel).toHaveBeenCalledWith(childSessionId);
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({
        status: 'timeout',
        error: expect.objectContaining({ code: 'provider_inactivity_timeout' }),
      }),
      expect.objectContaining({
        output: expect.objectContaining({
          status: 'timeout',
          error: expect.objectContaining({ code: 'provider_inactivity_timeout' }),
          livenessProbe: null,
        }),
        isError: true,
      }),
    );
  });

  it('times out when the backend liveness probe fails after the bounded timeout elapses', async () => {
    const runId = 'run_liveness_probe_failure_1';
    const callId = 'subagent_run_liveness_probe_failure_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_liveness_probe_failure' as SessionId;
    const cancel = vi.fn(async () => {});
    const probeTurnLiveness = vi.fn(async () => {
      throw new Error('probe unavailable');
    });

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(): Promise<void> {},
      cancel,
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {
        await new Promise<void>(() => {});
      },
      probeTurnLiveness,
    };

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const finishRun = vi.fn<FinishExecutionRun>();

    await expect(
      withTimeout(
        executeBoundedBackendRun({
          runId,
          callId,
          sidechainId,
          startedAtMs: 0,
          params: {
            sessionId: 'parent_session_liveness_probe_failure',
            intent: 'review',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            instructions: 'review it',
            permissionMode: 'read_only',
            retentionPolicy: 'ephemeral',
            runClass: 'bounded',
            ioMode: 'request_response',
          },
          controllers: new Map([[runId, ctrl]]),
          sendAcp: () => {},
          parentProvider: 'codex',
          getNowMs: () => 1,
          boundedTimeoutMs: 10,
          finishRun,
        }),
        100,
      ),
    ).resolves.toBeUndefined();

    expect(probeTurnLiveness).toHaveBeenCalledWith(childSessionId);
    expect(cancel).toHaveBeenCalledWith(childSessionId);
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({
        status: 'timeout',
        error: expect.objectContaining({ code: 'provider_inactivity_timeout' }),
      }),
      expect.objectContaining({
        output: expect.objectContaining({
          status: 'timeout',
          error: expect.objectContaining({ code: 'provider_inactivity_timeout' }),
          livenessProbe: null,
        }),
        isError: true,
      }),
    );
  });

  it('classifies typed provider wait timeouts as execution-run timeouts', async () => {
    const runId = 'run_typed_provider_timeout_1';
    const callId = 'subagent_run_typed_provider_timeout_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_typed_provider_timeout' as SessionId;
    const cancel = vi.fn(async () => {});

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const livenessProbe = {
      active: false,
      reason: 'provider_idle',
    };
    const providerTimeout = Object.assign(
      new Error('Codex app-server response timeout after 250ms'),
      {
        executionRunErrorCode: 'provider_inactivity_timeout',
        livenessProbe,
      },
    );

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(): Promise<void> {},
      cancel,
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {
        throw providerTimeout;
      },
    };

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_typed_provider_timeout',
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        instructions: 'review it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers: new Map([[runId, ctrl]]),
      sendAcp: () => {},
      parentProvider: 'codex',
      getNowMs: () => 1,
      boundedTimeoutMs: 250,
      finishRun,
    });

    expect(cancel).toHaveBeenCalledWith(childSessionId);
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({
        status: 'timeout',
        error: expect.objectContaining({ code: 'provider_inactivity_timeout' }),
      }),
      expect.objectContaining({
        output: expect.objectContaining({
          status: 'timeout',
          error: expect.objectContaining({ code: 'provider_inactivity_timeout' }),
          livenessProbe,
        }),
        isError: true,
      }),
    );
  });

  it('preserves a typed non-timeout execution-run error code', async () => {
    const runId = 'run_typed_provider_failure_1';
    const callId = 'subagent_run_typed_provider_failure_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_typed_provider_failure' as SessionId;
    const providerFailure = Object.assign(
      new Error('Provider authentication expired'),
      {
        executionRunErrorCode: 'provider_auth_expired',
      },
    );

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(): Promise<void> {},
      async cancel(): Promise<void> {},
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {
        throw providerFailure;
      },
    };

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_typed_provider_failure',
        intent: 'memory_hints',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        instructions: 'remember it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers: new Map([[runId, ctrl]]),
      sendAcp: () => {},
      parentProvider: 'codex',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({
        status: 'failed',
        error: expect.objectContaining({ code: 'provider_auth_expired' }),
      }),
      expect.objectContaining({
        output: expect.objectContaining({
          status: 'failed',
          error: expect.objectContaining({ code: 'provider_auth_expired' }),
        }),
        isError: true,
      }),
    );
  });

  it('lets completion win when the run resolves while the timeout liveness probe is running', async () => {
    const runId = 'run_timeout_probe_race_1';
    const callId = 'subagent_run_timeout_probe_race_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_timeout_probe_race' as SessionId;

    let resolveProbe!: () => void;
    const probeCanReturn = new Promise<void>((resolve) => {
      resolveProbe = resolve;
    });
    let resolveTurn!: () => void;
    const turnDone = new Promise<void>((resolve) => {
      resolveTurn = resolve;
    });

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const cancel = vi.fn(async () => {});
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(): Promise<void> {
        ctrl.buffer = JSON.stringify({ findings: [], summary: 'ok' });
      },
      cancel,
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {
        await turnDone;
      },
      async probeTurnLiveness(): Promise<{ active: boolean; reason: string }> {
        resolveTurn();
        await probeCanReturn;
        return { active: false, reason: 'provider_idle_after_completion' };
      },
    };

    ctrl = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const finishRun = vi.fn<FinishExecutionRun>();
    const run = executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_timeout_probe_race',
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
        instructions: 'review it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers: new Map([[runId, ctrl]]),
      sendAcp: () => {},
      parentProvider: 'opencode',
      getNowMs: () => 1,
      boundedTimeoutMs: 10,
      finishRun,
    });

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    resolveProbe();
    await run;

    expect(cancel).not.toHaveBeenCalled();
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({
        output: expect.objectContaining({ status: 'succeeded' }),
      }),
      expect.objectContaining({ kind: 'review_findings.v2' }),
    );
  });

  it('repairs invalid plan output with a single JSON-only retry', async () => {
    const runId = 'run_plan_repair_1';
    const callId = 'subagent_run_plan_repair_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_session_plan_repair' as SessionId;

    const prompts: string[] = [];
    let sendPromptCount = 0;

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: childSessionId };
      },
      async sendPrompt(_sessionId: SessionId, prompt: string): Promise<void> {
        prompts.push(prompt);
        sendPromptCount += 1;
        if (sendPromptCount === 1) {
          ctrl.buffer = 'Here is the plan in prose, but not JSON.';
          return;
        }
        ctrl.buffer = [
          '{',
          '  \"summary\": \"Ok\",',
          '  \"sections\": [{ \"title\": \"Step 1\", \"items\": [\"Do it\"] }]',
          '}',
        ].join('\n');
      },
      async cancel(_sessionId: SessionId): Promise<void> {},
      onMessage(): void {},
      async dispose(): Promise<void> {},
      async waitForResponseComplete(): Promise<void> {},
    };

    ctrl = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);
    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_plan_repair',
        intent: 'plan',
        backendTarget: { kind: 'builtInAgent', agentId: 'pi' },
        instructions: 'plan it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'pi',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Return ONLY valid JSON');
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({
        output: expect.objectContaining({ status: 'succeeded' }),
      }),
      expect.objectContaining({ kind: 'plan_output.v1' }),
    );
  });

  it('fails bounded delegate runs immediately on classified assistant turn failure without JSON repair retry', async () => {
    const runId = 'run_agy_silent_fail_1';
    const callId = 'subagent_agy_silent_fail_1';
    const sidechainId = callId;
    const childSessionId: SessionId = 'child_agy_fail_1' as SessionId;
    const prompts: string[] = [];
    const handlers = new Set<(msg: AgentMessage) => void>();
    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });
    const classification = {
      kind: 'validation' as const,
      limitCategory: 'validation_failed' as const,
      serviceId: 'antigravity' as const,
      profileId: null,
      groupId: null,
      groupGeneration: null,
      credentialRevision: null,
      sourceProviderAccountId: null,
      sourceAccountLabel: null,
      failingAccessTokenFingerprint: null,
      resetsAtMs: null,
      retryAfterMs: null,
      quotaScope: 'account' as const,
      planType: null,
      rateLimits: { limitCategory: 'validation_failed' as const, resetAtMs: null, retryAfterMs: null, quotaScope: 'account' as const },
      source: 'stable_provider_message' as const,
    };
    const backend: AgentBackend = {
      async startSession() { return { sessionId: childSessionId }; },
      async sendPrompt(_sessionId, prompt) {
        prompts.push(prompt);
        for (const h of handlers) h({ type: 'model-output', textDelta: '\n⚠ Verification required\n' });
      },
      async cancel() {},
      onMessage(handler) { handlers.add(handler); },
      offMessage(handler) { handlers.delete(handler); },
      async dispose() {},
      async waitForResponseComplete() { return { kind: 'completed', stopReason: 'end_turn' }; },
      async classifyAssistantTurnFailure(input) {
        expect(input.text).toContain('⚠ Verification required');
        expect(input.stopReason).toBe('end_turn');
        expect(input.providerSessionId).toBe(childSessionId);
        return Object.assign(new Error('Verification required'), { runtimeAuthClassification: classification });
      },
    };
    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      backend,
      backendSupportsResume: false,
      childSessionId,
      buffer: '',
      sidechainStreamBuffer: '',
      sidechainStreamKey: '',
      streamWriter: null,
      cancelled: false,
      turnCount: 0,
      turnEpoch: 0,
      turnInFlight: false,
      turnCancelReason: null,
      turnCancelEpoch: null,
      pendingExternalMessages: [],
      pendingExternalMessagesSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };
    const controllers = new Map([[runId, ctrl]]);
    const runs = new Map<string, ExecutionRunState>();
    const messageHandler = createBackendControllerMessageHandler({
      ctrl,
      runId,
      sidechainId,
      intent: 'delegate',
      ioMode: 'request_response',
      sendAcp: () => {},
      parentProvider: 'agy',
      runs,
      backendSupportsResume: false,
      writeActivityMarker: async () => {},
      getNowMs: () => 1,
      isCurrentController: () => controllers.get(runId) === ctrl,
    });
    backend.onMessage(messageHandler);
    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_agy_1',
        intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
        instructions: 'do work',
        permissionMode: 'workspace_write',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: () => {},
      parentProvider: 'agy',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(prompts).toHaveLength(1);
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'failed', error: expect.objectContaining({ code: 'validation' }) }),
      expect.objectContaining({
        output: expect.objectContaining({ status: 'failed', error: expect.objectContaining({ code: 'validation' }) }),
        isError: true,
      }),
    );
  });

  it('fails bounded runs on refused outcome even without a custom classifier and preserves benign warning prose', async () => {
    const runCase = async (params: Readonly<{
      text: string;
      outcome: { kind: 'refused'; stopReason: 'refusal' } | { kind: 'completed'; stopReason: 'end_turn' };
      classifier?: AgentBackend['classifyAssistantTurnFailure'];
    }>) => {
      const runId = `run_outcome_${Math.random()}`;
      const callId = `call_${runId}`;
      const handlers = new Set<(msg: AgentMessage) => void>();
      let resolveTerminal!: () => void;
      const backend: AgentBackend = {
        async startSession() { return { sessionId: 'child_1' as SessionId }; },
        async sendPrompt() {
          for (const h of handlers) h({ type: 'model-output', textDelta: params.text });
        },
        async cancel() {},
        onMessage(handler) { handlers.add(handler); },
        async dispose() {},
        async waitForResponseComplete() { return params.outcome; },
        ...(params.classifier ? { classifyAssistantTurnFailure: params.classifier } : {}),
      };
      const ctrl: ExecutionRunBackendController = {
        kind: 'backend',
        backend,
        backendSupportsResume: false,
        childSessionId: 'child_1' as SessionId,
        buffer: '',
        sidechainStreamBuffer: '',
        sidechainStreamKey: '',
        streamWriter: null,
        cancelled: false,
        turnCount: 0,
        turnEpoch: 0,
        turnInFlight: false,
        turnCancelReason: null,
        turnCancelEpoch: null,
        pendingExternalMessages: [],
        pendingExternalMessagesSignal: null,
        lastMarkerWriteAtMs: 0,
        terminalPromise: new Promise<void>((resolve) => { resolveTerminal = resolve; }),
        resolveTerminal,
      };
      const controllers = new Map([[runId, ctrl]]);
      backend.onMessage(createBackendControllerMessageHandler({
        ctrl,
        runId,
        sidechainId: callId,
        intent: 'delegate',
        ioMode: 'request_response',
        sendAcp: () => {},
        parentProvider: 'agy',
        runs: new Map(),
        backendSupportsResume: false,
        writeActivityMarker: async () => {},
        getNowMs: () => 1,
        isCurrentController: () => controllers.get(runId) === ctrl,
      }));
      const finishRun = vi.fn<FinishExecutionRun>();
      await executeBoundedBackendRun({
        runId,
        callId,
        sidechainId: callId,
        startedAtMs: 0,
        params: {
          sessionId: 'parent_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'agy' },
          instructions: 'do work',
          permissionMode: 'workspace_write',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        controllers,
        sendAcp: () => {},
        parentProvider: 'agy',
        getNowMs: () => 1,
        boundedTimeoutMs: null,
        finishRun,
      });
      return finishRun.mock.calls[0]?.[1];
    };

    const refused = await runCase({
      text: JSON.stringify({ summary: 'should fail', deliverables: [] }),
      outcome: { kind: 'refused', stopReason: 'refusal' },
    });
    expect(refused).toMatchObject({ status: 'failed' });

    const { classifyAgyAssistantTurnFailure } = await import('@/backends/agy/connectedServices/classifyAgyRuntimeFailure');
    const refusedClassified = await runCase({
      text: '\n⚠ Individual quota reached. Resets in 2h.\n',
      outcome: { kind: 'refused', stopReason: 'refusal' },
      classifier: (input) => classifyAgyAssistantTurnFailure({
        ...input,
        stopReason: (input.stopReason ?? null) as any,
        processEnv: {},
      }),
    });
    expect(refusedClassified).toMatchObject({ status: 'failed', error: { code: 'usage_limit' } });

    const benign = await runCase({
      text: `Note: ⚠ check logs.\n${JSON.stringify({ summary: 'Done', deliverables: [{ id: 'd1', title: 'Ok' }] })}`,
      outcome: { kind: 'completed', stopReason: 'end_turn' },
      classifier: (input) => classifyAgyAssistantTurnFailure({
        ...input,
        stopReason: (input.stopReason ?? null) as any,
        processEnv: {},
      }),
    });
    expect(benign).toMatchObject({ status: 'succeeded' });

    const pluginNotice = await runCase({
      text: `${JSON.stringify({ summary: 'Done', deliverables: [{ id: 'd1', title: 'Ok' }] })}\n⚠ The docs plugin needs you to sign in. Open /plugin to sign in.`,
      outcome: { kind: 'completed', stopReason: 'end_turn' },
      classifier: (input) => classifyAgyAssistantTurnFailure({
        ...input,
        stopReason: (input.stopReason ?? null) as any,
        processEnv: {},
      }),
    });
    expect(pluginNotice).toMatchObject({ status: 'succeeded' });
  });
});
