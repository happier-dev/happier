import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { configuration } from '@/configuration';

function makeDirectRun(
  runId: string,
  overrides: Partial<ExecutionRunState> = {},
): ExecutionRunState {
  return {
    runId,
    callId: `call_${runId}`,
    sidechainId: `side_${runId}`,
    sessionId: 'sess_target',
    depth: 1,
    intent: 'delegate',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    backendId: 'claude',
    instructions: 'Run task',
    permissionMode: 'read_only',
    retentionPolicy: 'ephemeral',
    runClass: 'bounded',
    ioMode: 'request_response',
    status: 'succeeded',
    startedAtMs: 1_000,
    finishedAtMs: 2_000,
    resumeHandle: null,
    ...overrides,
  };
}

describe('ExecutionRunHostBridge.countWorkingDirectExecutionRuns cost contract', () => {
  const tempDirs: string[] = [];
  const origHappyHomeDir = configuration.happyHomeDir;
  const origSecretKeyFile = configuration.deviceLocalSecretKeyFile;

  afterEach(() => {
    (configuration as unknown as { happyHomeDir: string }).happyHomeDir = origHappyHomeDir;
    (configuration as unknown as { deviceLocalSecretKeyFile: string }).deviceLocalSecretKeyFile = origSecretKeyFile;
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  async function measureCountAndProjections(finishedCount: number): Promise<{ active: number; projectionCalls: number }> {
    const dir = mkdtempSync(join(tmpdir(), 'b1-28-count-working-'));
    tempDirs.push(dir);
    (configuration as unknown as { happyHomeDir: string }).happyHomeDir = dir;
    (configuration as unknown as { deviceLocalSecretKeyFile: string }).deviceLocalSecretKeyFile = join(dir, 'device-key.json');

    const bridge = new ExecutionRunHostBridge({
      parentProvider: 'claude',
      cwd: dir,
      sendAcp: async () => {},
    });

    try {
      const internals = bridge as unknown as {
        runs: Map<string, ExecutionRunState>;
        projectInputTurns: (...args: unknown[]) => unknown;
      };

      const terminalStatuses: ExecutionRunState['status'][] = ['succeeded', 'failed', 'cancelled', 'timeout'];
      for (let i = 0; i < finishedCount; i += 1) {
        const status = terminalStatuses[i % terminalStatuses.length]!;
        const runClass = i % 2 === 0 ? 'bounded' : 'long_lived';
        internals.runs.set(`run_done_${i}`, makeDirectRun(`run_done_${i}`, { status, runClass }));
      }

      // 1. Running bounded direct run -> counts as active.
      internals.runs.set('run_active_bounded', makeDirectRun('run_active_bounded', {
        status: 'running',
        runClass: 'bounded',
        finishedAtMs: undefined,
      }));
      // 2. Running long_lived direct run with active turn -> counts as active.
      internals.runs.set('run_active_long_lived', makeDirectRun('run_active_long_lived', {
        status: 'running',
        runClass: 'long_lived',
        finishedAtMs: undefined,
        inputTurns: {
          occurrenceId: 'occ_1',
          current: {
            turnId: 'turn_1',
            inputIds: ['inp_1'],
            state: 'active',
          },
        },
      }));
      // 3. Running long_lived direct run with resting last turn -> NOT active.
      internals.runs.set('run_resting_long_lived', makeDirectRun('run_resting_long_lived', {
        status: 'running',
        runClass: 'long_lived',
        finishedAtMs: undefined,
        inputTurns: {
          occurrenceId: 'occ_2',
          last: {
            turnId: 'turn_2',
            inputIds: ['inp_2'],
            state: 'completed',
          },
        },
      }));
      // 4. Running bounded direct run paused on usage-limit wait -> NOT active.
      internals.runs.set('run_usage_wait', makeDirectRun('run_usage_wait', {
        status: 'running',
        runClass: 'bounded',
        finishedAtMs: undefined,
        usageLimitRecovery: {
          status: 'waiting',
          resetAtMs: null,
          nextCheckAtMs: 9_999_999,
          reason: 'usage_limit',
        },
      }));
      // 5. Excluded non-direct / foreign-session running runs -> NOT active.
      internals.runs.set('run_workflow', makeDirectRun('run_workflow', {
        status: 'running',
        finishedAtMs: undefined,
        originWorkflowRunId: 'wf_1',
      }));
      internals.runs.set('run_child', makeDirectRun('run_child', {
        status: 'running',
        finishedAtMs: undefined,
        parentRunId: 'run_parent',
      }));
      internals.runs.set('run_person', makeDirectRun('run_person', {
        status: 'running',
        finishedAtMs: undefined,
        personStarterAccountId: 'acct_person',
      }));
      internals.runs.set('run_other_session', makeDirectRun('run_other_session', {
        status: 'running',
        finishedAtMs: undefined,
        sessionId: 'sess_other',
      }));

      const projectSpy = vi.spyOn(internals, 'projectInputTurns');
      const active = bridge.countWorkingDirectExecutionRuns('sess_target');
      return { active, projectionCalls: projectSpy.mock.calls.length };
    } finally {
      await bridge.dispose();
    }
  }

  it('skips finished runs before projecting input turns while preserving active, resting, usage-limit, and exclusion rules', async () => {
    const small = await measureCountAndProjections(2);
    const large = await measureCountAndProjections(40);

    expect(small.active).toBe(2);
    expect(large.active).toBe(2);
    expect(small.projectionCalls).toBe(3);
    expect(large.projectionCalls - small.projectionCalls).toBe(0);
  });
});


describe('ExecutionRunHostBridge.readHelpersOut', () => {
  it('keeps a usage-limit helper as outstanding work for its originating request', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'b1-28-read-helpers-'));
    const originalHome = configuration.happyHomeDir;
    const originalKey = configuration.deviceLocalSecretKeyFile;
    (configuration as unknown as { happyHomeDir: string }).happyHomeDir = dir;
    (configuration as unknown as { deviceLocalSecretKeyFile: string }).deviceLocalSecretKeyFile = join(dir, 'device-key.json');
    const bridge = new ExecutionRunHostBridge({ parentProvider: 'claude', cwd: dir, sendAcp: async () => {} });
    try {
      const internals = bridge as unknown as { runs: Map<string, ExecutionRunState> };
      internals.runs.set('run_usage_wait', makeDirectRun('run_usage_wait', {
        status: 'running',
        finishedAtMs: undefined,
        usageLimitRecovery: { status: 'waiting', resetAtMs: null, nextCheckAtMs: 9_999_999, reason: 'usage_limit' },
        inputTurns: { occurrenceId: 'occ-1', current: { turnId: 'turn-1', inputIds: ['input-1'], state: 'active' } },
        launch: { launchOrigin: { kind: 'session', sessionId: 'sess_target', startedBy: { requestLocalId: 'request-1' } } },
      }));
      expect(bridge.readHelpersOut('sess_target', 'request-1')).toBe('this_request');
    } finally {
      await bridge.dispose();
      (configuration as unknown as { happyHomeDir: string }).happyHomeDir = originalHome;
      (configuration as unknown as { deviceLocalSecretKeyFile: string }).deviceLocalSecretKeyFile = originalKey;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
