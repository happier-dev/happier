import { describe, expect, it, vi } from 'vitest';

import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { createNativeProcessCustodyForHost } from '@/plugins/runtime/invocation/services/exec';

import { stopExecutionRun } from './executionRunStop';
import type { ExecutionRunState } from './executionRunTypes';

describe('stopExecutionRun permission cleanup', () => {
  it('verifies every Agent process in a detached Voice Run before Stop succeeds', async () => {
    const runId = 'run-voice-process-stop';
    const chat = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const terminal = Promise.withResolvers<void>();
    const nativeProcessOwner = createNativeProcessCustodyForHost();
    const stopChat = vi.fn(() => chat.promise);
    const stopCommit = vi.fn(() => commit.promise);
    nativeProcessOwner.retain({ dispose: stopChat, waitForSettlement: () => chat.promise });
    nativeProcessOwner.retain({ dispose: stopCommit, waitForSettlement: () => commit.promise });
    const run = { runId, sessionId: null, status: 'running' } as ExecutionRunState;
    const runs = new Map([[runId, run]]);
    const controllers = new Map<string, ExecutionRunController>([[runId, {
      kind: 'voice_agent', voiceAgentId: runId, nativeProcessOwner, resolveTerminal: terminal.resolve,
    } as ExecutionRunController]]);
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => { throw new Error('Native process custody is the boundary under test'); },
    });
    const stopping = stopExecutionRun({
      runId, runs, controllers, voiceAgentManager, getNowMs: () => 2,
      finishRun: async () => { runs.set(runId, { ...run, status: 'cancelled' }); },
    });
    try {
      let returned = false;
      void stopping.then(() => { returned = true; });
      await vi.waitFor(() => expect(stopCommit).toHaveBeenCalledOnce());
      chat.resolve();
      await Promise.resolve();
      expect(stopChat).toHaveBeenCalledOnce();
      expect(stopCommit).toHaveBeenCalledOnce();
      expect(returned).toBe(false);
      expect(() => nativeProcessOwner.assertOpen()).toThrow();
      commit.resolve();
      await expect(stopping).resolves.toEqual({ ok: true, status: 'cancelled' });
      await terminal.promise;
    } finally {
      chat.resolve();
      commit.resolve();
      await stopping;
      await voiceAgentManager.dispose();
    }
  });

  it('joins owned Agent exit across Stop calls and keeps a refused exit retryable', async () => {
    const runId = 'run-process-stop';
    const exit = Promise.withResolvers<void>();
    const terminal = Promise.withResolvers<void>();
    const stopOwnedProcesses = vi.fn().mockReturnValueOnce(exit.promise).mockResolvedValue(undefined);
    const run = { runId, status: 'running' } as ExecutionRunState;
    const runs = new Map([[runId, run]]);
    const controllers = new Map<string, ExecutionRunController>([[runId, {
      kind: 'backend',
      backend: { stopOwnedProcesses, dispose: async () => {} },
      admittedLiveInterventions: [],
      resolveTerminal: terminal.resolve,
    } as unknown as ExecutionRunController]]);
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => { throw new Error('Voice runtime is not used by this test'); },
    });
    const stop = () => stopExecutionRun({
      runId, runs, controllers, voiceAgentManager, getNowMs: () => 2,
      finishRun: async () => { runs.set(runId, { ...run, status: 'cancelled' }); },
    });
    try {
      const original = stop();
      await vi.waitFor(() => expect(stopOwnedProcesses).toHaveBeenCalledOnce());
      expect(runs.get(runId)?.status).toBe('cancelled');
      const concurrent = stop();
      exit.reject(new Error('Native exit observation unavailable'));
      await expect(original).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_stop_unavailable' });
      await expect(concurrent).resolves.toMatchObject({ ok: false, errorCode: 'execution_run_stop_unavailable' });
      await terminal.promise;
      await expect(stop()).resolves.toEqual({ ok: true, status: 'cancelled', outcome: 'already_finished' });
      await expect(stop()).resolves.toEqual({ ok: true, status: 'cancelled', outcome: 'already_finished' });
      expect(stopOwnedProcesses).toHaveBeenCalledTimes(2);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('keeps a Review running until Stop verifies its Agent exit', async () => {
    const runId = 'running-review';
    const exit = Promise.withResolvers<void>();
    const stopOwnedProcesses = vi.fn(() => exit.promise);
    const run = { runId, intent: 'review', status: 'running' } as ExecutionRunState;
    const runs = new Map([[runId, run]]);
    const controllers = new Map<string, ExecutionRunController>([[runId, {
      kind: 'backend',
      backend: { stopOwnedProcesses, dispose: async () => {} },
      admittedLiveInterventions: [],
      resolveTerminal: () => {},
    } as unknown as ExecutionRunController]]);
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => { throw new Error('Voice runtime is unused'); },
    });
    const stopping = stopExecutionRun({
      runId, intent: 'explicit_stop', runs, controllers, voiceAgentManager, getNowMs: () => 2,
      finishRun: async () => { runs.set(runId, { ...run, status: 'cancelled' }); },
    });
    try {
      await vi.waitFor(() => expect(stopOwnedProcesses).toHaveBeenCalledOnce());
      expect(runs.get(runId)?.status).toBe('running');
      exit.resolve();
      await expect(stopping).resolves.toEqual({ ok: true, status: 'cancelled' });
      expect(runs.get(runId)?.status).toBe('cancelled');
    } finally {
      exit.resolve();
      await stopping;
      await voiceAgentManager.dispose();
    }
  });

  it('reports the terminal status when host publication retires the controller during Stop', async () => {
    const runId = 'run-ended-during-stop';
    const barrier = Promise.withResolvers<void>();
    const run = { runId, status: 'running' } as ExecutionRunState;
    const runs = new Map([[runId, run]]);
    const controllers = new Map<string, ExecutionRunController>([[runId, {
      kind: 'backend',
      hostWorkPending: true,
      lastInputTurn: { turnId: 'turn-1', inputIds: ['input-1'], state: 'completed' },
      pendingHostBarrier: barrier.promise,
    } as ExecutionRunController]]);
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => { throw new Error('Voice runtime is not used by this test'); },
    });
    const finishRun = vi.fn(async () => { throw new Error('The original terminal outcome should survive Stop'); });
    const stop = () => stopExecutionRun({
      runId, runs, controllers, voiceAgentManager, getNowMs: () => 2, finishRun,
    });
    try {
      const stopping = stop();
      runs.set(runId, { ...run, status: 'succeeded', finishedAtMs: 2 });
      controllers.delete(runId);
      barrier.resolve();
      await expect(stopping).resolves.toEqual({ ok: true, status: 'succeeded', outcome: 'already_finished' });
      await expect(stop()).resolves.toEqual({ ok: true, status: 'succeeded', outcome: 'already_finished' });
      expect(finishRun).not.toHaveBeenCalled();
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('waits for exact Workflow observation persistence before publishing cancellation', async () => {
    const runId = 'run-workflow';
    const events: string[] = [];
    let releaseObservation!: () => void;
    const pendingHostBarrier = new Promise<void>((resolve) => {
      releaseObservation = () => {
        events.push('observation-persisted');
        resolve();
      };
    });
    const controller = {
      kind: 'backend',
      runtimeId: null,
      cancelled: false,
      currentInputTurn: { turnId: 'turn-1', inputIds: ['input-1'], state: 'active' },
      backend: { dispose: vi.fn(async () => undefined) },
      pendingHostBarrier,
      terminalMarkerWritePromise: Promise.resolve(),
      admittedLiveInterventions: [],
      admittedLiveInterventionsSignal: null,
      resolveTerminal: vi.fn(),
    } as never;
    const run = {
      runId,
      status: 'running',
      callId: 'call-1',
      sidechainId: 'sidechain-1',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      intent: 'agent',
      startedAtMs: 1,
      inputTurns: {
        occurrenceId: 'occurrence-1',
        current: { turnId: 'turn-1', inputIds: ['input-1'], state: 'active' },
      },
    } as never;
    const runs = new Map<string, ExecutionRunState>([[runId, run]]);
    const controllers = new Map<string, ExecutionRunController>([[runId, controller]]);
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => { throw new Error('Voice runtime is not used by this test'); },
    });
    const finishRun = vi.fn(async () => {
      const current = runs.get(runId);
      if (!current) throw new Error('Expected the stopping Run');
      runs.set(runId, { ...current, status: 'cancelled', finishedAtMs: 2 });
      events.push('terminal-published');
    });

    try {
      const stopping = stopExecutionRun({
        runId, runs, controllers, voiceAgentManager, getNowMs: () => 2, finishRun,
      });
      await Promise.resolve();
      expect(finishRun).not.toHaveBeenCalled();

      releaseObservation();
      await expect(stopping).resolves.toEqual({ ok: true, status: 'cancelled' });
      expect(events).toEqual(['observation-persisted', 'terminal-published']);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('keeps the exact input interaction store reachable until pending permissions are aborted', async () => {
    const runId = 'run-detached';
    const interactionStore = { registerResponseTargetHandler: vi.fn() };
    const releaseResponseTarget = vi.fn();
    let controller!: ExecutionRunController;
    let observedInteractionStoreDuringAbort: unknown = null;
    const abortPendingPermissionRequests = vi.fn(async () => {
      if (controller.kind !== 'backend') return;
      observedInteractionStoreDuringAbort = controller.currentInputPermissionRequestStore?.store ?? null;
    });
    const resolveTerminal = vi.fn();
    controller = {
      kind: 'backend',
      runtimeId: null,
      cancelled: false,
      currentInputTurn: { turnId: 'turn-1', inputIds: ['input-1'], state: 'active' },
      currentInputPermissionRequestStore: {
        localInputId: 'input-1',
        turnId: 'turn-1',
        store: interactionStore,
        releaseResponseTarget,
      },
      backend: {
        abortPendingPermissionRequests,
        dispose: vi.fn(async () => undefined),
      },
      terminalMarkerWritePromise: Promise.resolve(),
      admittedLiveInterventions: [],
      admittedLiveInterventionsSignal: null,
      resolveTerminal,
    } as never;
    const run = {
      runId,
      status: 'running',
      callId: 'call-1',
      sidechainId: 'sidechain-1',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      intent: 'agent',
      startedAtMs: 1,
      inputTurns: {
        occurrenceId: 'occurrence-1',
        current: { turnId: 'turn-1', inputIds: ['input-1'], state: 'active' },
      },
    } as never;
    const runs = new Map<string, ExecutionRunState>([[runId, run]]);
    const controllers = new Map<string, ExecutionRunController>([[runId, controller]]);
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('Voice runtime is not used by this test');
      },
    });

    try {
      await expect(stopExecutionRun({
        runId,
        runs,
        controllers,
        voiceAgentManager,
        getNowMs: () => 2,
        finishRun: async (_runId, terminal) => {
          const current = runs.get(runId);
          if (!current) throw new Error('expected execution run state');
          runs.set(runId, { ...current, ...terminal });
        },
      })).resolves.toEqual({ ok: true, status: 'cancelled' });

      expect(abortPendingPermissionRequests).toHaveBeenCalledWith('Execution run settled');
      expect(observedInteractionStoreDuringAbort).toBe(interactionStore);
      expect(releaseResponseTarget).toHaveBeenCalledOnce();
      expect(resolveTerminal).toHaveBeenCalledOnce();
    } finally {
      await voiceAgentManager.dispose();
    }
  });
});
