import { describe, expect, it, vi } from 'vitest';

import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import type { FinishExecutionRun } from '@/agent/runtime/bridges/executionRun/executionRunFinishRun';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import {
  createTestExecutionRunHostRuntime,
  type TestExecutionRunHostRuntime,
  type TestExecutionRunHostRuntimeOptions,
} from '@/agent/runtime/bridges/executionRun/testkit';

import { executeBoundedBackendRun } from '@/agent/runtime/bridges/executionRun/bounded/loop';
import { createExecutionRunCodedError } from '@/agent/runtime/bridges/executionRun/errors';
import { registerTranscriptSecret } from '@/api/session/client/transport/transcriptSecretRedaction';
import { buildNativeReviewOutputSchema } from '@/agent/reviews/normalize/nativeReviewOutputSchema';

const TEST_PRIMARY_BACKEND_ID = `${'primary'}.${'backend'}` as never;
const TEST_RECOVERY_BACKEND_ID = `${'recovery'}.${'backend'}` as never;

type PromptRuntimeHandler = (
  runtime: TestExecutionRunHostRuntime,
  runtimeId: string,
  prompt: string,
) => void | Promise<void>;

function createPromptRuntime(
  onSendPrompt: PromptRuntimeHandler,
  opts: Omit<TestExecutionRunHostRuntimeOptions, 'onSendPrompt'> = {},
): TestExecutionRunHostRuntime {
  let runtime: TestExecutionRunHostRuntime;
  runtime = createTestExecutionRunHostRuntime({
    ...opts,
    onSendPrompt: async (runtimeId, prompt) => {
      await onSendPrompt(runtime, runtimeId, prompt);
    },
  });
  return runtime;
}

function createRuntimeWithBlockingSendPromptNoWaiter(): Readonly<{
  runtime: ExecutionRunHostRuntime;
  getSendPromptCount: () => number;
}> {
  let sendPromptCount = 0;
  let unblockFirstPrompt: (() => void) | null = null;

  const runtime = createPromptRuntime(
    async () => {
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
    {
      onCancel: async () => {
        unblockFirstPrompt?.();
        unblockFirstPrompt = null;
      },
    },
  );

  return { runtime, getSendPromptCount: () => sendPromptCount };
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
  it.each(['terminal then admission', 'cancel refused', 'runtime ended'] as const)(
    'settles a bounded replacement from its provider outcome (%s)',
    async (scenario) => {
      const runId = 'run_replacement';
      const runtimeId = 'child_replacement';
      const cancelAcknowledged = Promise.withResolvers<void>();
      const firstTerminal = Promise.withResolvers<void>();
      const replacementStarted = Promise.withResolvers<void>();
      const replacementAdmission = Promise.withResolvers<void>();
      const externalReply = Promise.withResolvers<void>();
      const terminal = Promise.withResolvers<void>();
      const failure = createExecutionRunCodedError(
        scenario === 'cancel refused' ? 'provider_request_rejected' : 'provider_runtime_ended',
        scenario === 'cancel refused' ? 'Provider refused the cancel request' : 'Provider runtime exited',
      );
      const prompts: string[] = [];
      const runtime = createPromptRuntime(async (_runtime, _runtimeId, prompt) => {
        prompts.push(prompt);
        if (prompts.length > 1) {
          replacementStarted.resolve();
          await replacementAdmission.promise;
        }
      }, {
        async onCancel() {
          cancelAcknowledged.resolve();
          if (scenario === 'cancel refused') throw failure;
        },
        onWaitForTurnCompletion: async () => {
          if (prompts.length === 1) await firstTerminal.promise;
        },
      });
      const controller: ExecutionRunBackendController = {
        kind: 'backend', controllerOccurrenceId: 'bounded-replacement', backend: runtime,
        backendSupportsResume: false, runtimeId,
        buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null,
        cancelled: false, turnCount: 0, turnEpoch: 0, turnInFlight: false,
        turnCancelReason: null, turnCancelEpoch: null, admittedLiveInterventions: [{
          message: 'external replacement', delivery: 'interrupt',
          resolve: externalReply.resolve, reject: externalReply.reject,
        }],
        admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
        terminalPromise: terminal.promise, resolveTerminal: terminal.resolve,
      };
      const finishRun = vi.fn<FinishExecutionRun>().mockResolvedValue(undefined);
      const run = executeBoundedBackendRun({
        runId, callId: 'call', sidechainId: 'sidechain', startedAtMs: 0,
        params: {
          sessionId: 'parent-session', intent: 'memory_hints',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_PRIMARY_BACKEND_ID },
          instructions: 'start', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
          runClass: 'bounded', ioMode: 'request_response',
        },
        controllers: new Map([[runId, controller]]),
        sendAcp: async () => {}, parentProvider: TEST_PRIMARY_BACKEND_ID, getNowMs: () => 1,
        boundedTimeoutMs: null, finishRun,
      });
      let receiptSettled = false;
      const reply = externalReply.promise.then(
        () => { receiptSettled = true; return { ok: true }; },
        (error: unknown) => { receiptSettled = true; return { ok: false, error }; },
      );

      try {
        await cancelAcknowledged.promise;
        if (scenario === 'cancel refused') {
          expect(await reply).toEqual({ ok: false, error: failure });
          expect(controller.turnInFlight).toBe(true);
          expect(finishRun).not.toHaveBeenCalled();
          firstTerminal.resolve();
        } else {
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(prompts).toHaveLength(1);
          expect(receiptSettled).toBe(false);
          if (scenario === 'runtime ended') {
            firstTerminal.reject(failure);
            expect(await reply).toEqual({ ok: false, error: failure });
          } else {
            firstTerminal.resolve();
            await replacementStarted.promise;
            expect(receiptSettled).toBe(false);
            expect(prompts[1]).toContain('external replacement');
            replacementAdmission.resolve();
            expect(await reply).toEqual({ ok: true });
          }
        }
        await run;
        expect(prompts).toHaveLength(scenario === 'terminal then admission' ? 2 : 1);
        if (scenario === 'runtime ended') {
          expect(finishRun).toHaveBeenCalledWith(runId, expect.objectContaining({
            status: 'failed', error: expect.objectContaining({ code: 'provider_runtime_ended' }),
          }), expect.anything());
        }
      } finally {
        firstTerminal.resolve();
        replacementAdmission.resolve();
        await run;
      }
    },
  );

  it('rejects a bounded external send before a provider effect when generation admission fails', async () => {
    const runId = 'run_generation_fence';
    const { runtime, getSendPromptCount } = createRuntimeWithBlockingSendPromptNoWaiter();
    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => { resolveTerminal = resolve; });
    const ctrl: ExecutionRunBackendController = {
      kind: 'backend', controllerOccurrenceId: 'bounded-controller-2', backend: runtime, backendSupportsResume: false, runtimeId: 'child_session_1',
      buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null, cancelled: false,
      turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
      admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
      terminalPromise, resolveTerminal,
    };
    const controllers = new Map([[runId, ctrl]]);
    const externalAck = new Promise<void>((resolve, reject) => {
      ctrl.admittedLiveInterventions.push({
        message: 'external message', delivery: 'interrupt', resolve, reject,
        authorizeProviderEffect: async () => {
          const error = new Error('Connected-service credentials changed. Restart or resume this execution run before sending.');
          Object.assign(error, { executionRunErrorCode: 'execution_run_connected_service_generation_refresh_required' });
          throw error;
        },
      });
    });
    const runPromise = executeBoundedBackendRun({
      runId, callId: 'call_generation_fence', sidechainId: 'call_generation_fence', startedAtMs: 0,
      params: {
        sessionId: 'parent_session_1', intent: 'memory_hints',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_PRIMARY_BACKEND_ID }, instructions: 'start',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      },
      controllers, sendAcp: async () => {}, parentProvider: TEST_PRIMARY_BACKEND_ID, getNowMs: () => 1,
      boundedTimeoutMs: null, finishRun: async () => {},
    });

    await expect(withTimeout(externalAck, 250)).rejects.toThrow('Connected-service credentials changed');
    expect(getSendPromptCount()).toBe(1);
    ctrl.cancelled = true;
    await runtime.cancel('child_session_1');
    await withTimeout(runPromise, 1_000);
  });

  it('processes external cancel+send while sendPrompt is still in-flight (without waitForResponseComplete)', async () => {
    const runId = 'run_test_blocking_send_1';
    const callId = 'subagent_run_test_blocking_send_1';
    const sidechainId = callId;

    const { runtime, getSendPromptCount } = createRuntimeWithBlockingSendPromptNoWaiter();

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    const ctrl: ExecutionRunBackendController = {
      kind: 'backend',
      controllerOccurrenceId: 'bounded-controller-4',
      backend: runtime,
      backendSupportsResume: false,
      runtimeId: 'child_session_1',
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
      admittedLiveInterventions: [],
      admittedLiveInterventionsSignal: null,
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

    ctrl.admittedLiveInterventions.push({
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
        backendTarget: { kind: 'builtInAgent', agentId: TEST_PRIMARY_BACKEND_ID },
        instructions: 'start',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp: async () => {},
      parentProvider: TEST_PRIMARY_BACKEND_ID,
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun: async () => {},
    });

    await withTimeout(externalAck, 250);
    await withTimeout(runPromise, 2_000);
    expect(getSendPromptCount()).toBe(2);
  });

  it.each(['repair succeeds', 'account notice repeats'] as const)('settles delegate output after a single JSON-only retry (%s)', async (mode) => {
    const syntheticSecret = 'synthetic-provider-notice-secret';
    const providerNotice = `This account cannot use the selected model. Reference: ${syntheticSecret}`;
    const safeNotice = 'This account cannot use the selected model. Reference: [redacted]';
    const runId = 'run_delegate_repair_1';
    const callId = 'subagent_run_delegate_repair_1';
    const sidechainId = callId;
    const runtimeId = 'child_session_delegate_repair';

    const prompts: string[] = [];
    let sendPromptCount = 0;

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const runtime = createPromptRuntime(
      (_runtime, _sessionId, prompt) => {
        prompts.push(prompt);
        sendPromptCount += 1;
        if (mode === 'account notice repeats') {
          ctrl.buffer = providerNotice;
          return;
        }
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
      { runtimeId, onWaitForTurnCompletion: async () => {} },
    );

    ctrl = {
      kind: 'backend',
      controllerOccurrenceId: `${runId}-occurrence`,
      backend: runtime,
      backendSupportsResume: false,
      runtimeId,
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
      admittedLiveInterventions: [],
      admittedLiveInterventionsSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);
    const finishRun = vi.fn<FinishExecutionRun>();

    const unregisterSecret = registerTranscriptSecret(syntheticSecret);
    try {
      await executeBoundedBackendRun({
        runId,
        callId,
        sidechainId,
        startedAtMs: 0,
        params: {
          sessionId: 'parent_session_delegate_repair',
          intent: 'delegate',
          resultContract: { kind: 'json', schema: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } },
          backendTarget: { kind: 'builtInAgent', agentId: mode === 'account notice repeats' ? 'antigravity' : 'pi' },
          instructions: 'do the thing',
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        controllers,
        sendAcp: async () => {},
        parentProvider: 'pi',
        getNowMs: () => 1,
        boundedTimeoutMs: null,
        finishRun,
      });
    } finally { unregisterSecret(); }

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Return only one strict JSON value');
    if (mode === 'account notice repeats') {
      expect(finishRun).toHaveBeenCalledWith(
        runId,
        expect.objectContaining({ status: 'failed', summary: safeNotice, error: { code: 'invalid_output', message: safeNotice } }),
        expect.objectContaining({ isError: true, output: expect.objectContaining({ status: 'failed', summary: safeNotice }) }),
        undefined,
      );
      return;
    }
    expect(finishRun).toHaveBeenCalledWith(
      runId,
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({
        output: expect.objectContaining({ summary: 'Ok' }),
      }),
      undefined,
    );
  });

  it('uses a repair prompt whose JSON example can be copied verbatim (delegate)', async () => {
    const runId = 'run_delegate_repair_copycat_1';
    const callId = 'subagent_run_delegate_repair_copycat_1';
    const sidechainId = callId;
    const runtimeId = 'child_session_delegate_repair_copycat';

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
    const runtime = createPromptRuntime(
      (_runtime, _sessionId, prompt) => {
        prompts.push(prompt);
        sendPromptCount += 1;
        if (sendPromptCount === 1) {
          ctrl.buffer = '';
          return;
        }
        ctrl.buffer = extractFirstJsonObject(prompt);
      },
      { runtimeId, onWaitForTurnCompletion: async () => {} },
    );

    ctrl = {
      kind: 'backend',
      controllerOccurrenceId: `${runId}-occurrence`,
      backend: runtime,
      backendSupportsResume: false,
      runtimeId,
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
      admittedLiveInterventions: [],
      admittedLiveInterventionsSignal: null,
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
      sendAcp: async () => {},
      parentProvider: 'pi',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('A plain answer is fine.');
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
    const runtimeId = 'child_session_review_repair_schema';

    const prompts: string[] = [];
    let sendPromptCount = 0;

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const runtime = createPromptRuntime(
      (_runtime, _sessionId, prompt) => {
        prompts.push(prompt);
        sendPromptCount += 1;
        if (sendPromptCount === 1) {
          ctrl.buffer = 'Here are findings in prose, but not valid JSON.';
          return;
        }

        ctrl.buffer = JSON.stringify({
          reviewOutcome: 'complete', quality: null, summary: 'Review complete',
          overviewMarkdown: 'The backend ignores the prompt parameter.',
          findings: [{
            id: 'f1', title: 'Prompt is ignored', severity: 'medium', category: 'correctness',
            summary: 'The backend ignores the prompt parameter.',
            filePath: 'apps/cli/src/agent/reviews/prompt/buildStandardReviewPrompt.ts',
            startLine: 137, endLine: 137, whyItMatters: null, evidence: null,
            confidence: null, suggestion: null, patch: null,
          }],
          questions: [], assumptions: [],
        });
      },
      { runtimeId, onWaitForTurnCompletion: async () => {} },
    );

    ctrl = {
      kind: 'backend',
      controllerOccurrenceId: `${runId}-occurrence`,
      backend: runtime,
      backendSupportsResume: false,
      runtimeId,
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
      admittedLiveInterventions: [],
      admittedLiveInterventionsSignal: null,
      lastMarkerWriteAtMs: 0,
      terminalPromise,
      resolveTerminal,
    };

    const controllers = new Map([[runId, ctrl]]);
    const finishRun = vi.fn<FinishExecutionRun>();
    const sendAcp = vi.fn(async () => {});

    await executeBoundedBackendRun({
      runId,
      callId,
      sidechainId,
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_review_repair_schema',
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_RECOVERY_BACKEND_ID },
        instructions: 'review it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers,
      sendAcp,
      parentProvider: TEST_RECOVERY_BACKEND_ID,
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Return ONLY valid JSON');
    expect(prompts[1]).toContain(JSON.stringify(buildNativeReviewOutputSchema(undefined)));
    expect(prompts[1]).not.toContain('Do not run any tools.');
    expect(prompts[1]).toContain('because evidence is missing');
    expect(sendAcp).toHaveBeenCalledWith(TEST_RECOVERY_BACKEND_ID,
      { type: 'message', message: 'Review complete', sidechainId }, undefined);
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
    const runtimeId = 'child_session_wait_timeout';
    const waitTimeouts: Array<number | null | undefined> = [];

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const runtime = createPromptRuntime(
      () => {
        ctrl.buffer = JSON.stringify({ findings: [], summary: 'ok' });
      },
      {
        runtimeId,
        onWaitForTurnCompletion: async (timeoutMs) => {
          waitTimeouts.push(timeoutMs);
        },
      },
    );

    ctrl = {
      kind: 'backend',
      controllerOccurrenceId: `${runId}-occurrence`,
      backend: runtime,
      backendSupportsResume: false,
      runtimeId,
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
      admittedLiveInterventions: [],
      admittedLiveInterventionsSignal: null,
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
        backendTarget: { kind: 'builtInAgent', agentId: TEST_PRIMARY_BACKEND_ID },
        instructions: 'review it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers: new Map([[runId, ctrl]]),
      sendAcp: async () => {},
      parentProvider: TEST_PRIMARY_BACKEND_ID,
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

  it('repairs invalid plan output with a single JSON-only retry', async () => {
    const runId = 'run_plan_repair_1';
    const callId = 'subagent_run_plan_repair_1';
    const sidechainId = callId;
    const runtimeId = 'child_session_plan_repair';

    const prompts: string[] = [];
    let sendPromptCount = 0;

    let resolveTerminal!: () => void;
    const terminalPromise = new Promise<void>((resolve) => {
      resolveTerminal = resolve;
    });

    let ctrl!: ExecutionRunBackendController;
    const runtime = createPromptRuntime(
      (_runtime, _sessionId, prompt) => {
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
      { runtimeId, onWaitForTurnCompletion: async () => {} },
    );

    ctrl = {
      kind: 'backend',
      controllerOccurrenceId: `${runId}-occurrence`,
      backend: runtime,
      backendSupportsResume: false,
      runtimeId,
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
      admittedLiveInterventions: [],
      admittedLiveInterventionsSignal: null,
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
      sendAcp: async () => {},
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
});
