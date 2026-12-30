import type { SessionRunnerRestartDisabledReason } from '@happier-dev/protocol';
import { ExecutionRunListResponseSchema, isExecutionRunActive } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RUNNER_REPLACEMENT_RUN_LIST_REQUEST } from '@/agent/runtime/bridges/executionRun/executionRunBridgeContract';

import { createExecutionRunLiveWorkProducer } from '../executionRunRegistry';
import { waitForChangeOrDeadline } from '../lifecycle/waitForChangeOrDeadline';
import type { PlannedRunnerRestartSignalAdmission, PlannedRunnerRestartSignalGateResult } from './types';

/** The live Run host decides activity. Registry changes wake the gate to read it again. */
export async function waitForSessionRunnerChildTurns(input: Readonly<{
  signal: AbortSignal;
  readRuns: (request: typeof RUNNER_REPLACEMENT_RUN_LIST_REQUEST) => Promise<unknown>;
  assertSessionProcessCurrent: () => Promise<void>;
  readForegroundActivity: () => SessionRunnerRestartDisabledReason | null;
  admission?: PlannedRunnerRestartSignalAdmission;
  holdInput?: () => Promise<void>;
  acknowledgeBoundary?: () => void;
  onWorkingRun?: () => void;
}>): Promise<PlannedRunnerRestartSignalGateResult> {
  const { signal, readRuns, assertSessionProcessCurrent, readForegroundActivity, admission, holdInput, acknowledgeBoundary, onWorkingRun } = input;
  const readActive = async (): Promise<boolean> => {
    const { runs } = ExecutionRunListResponseSchema.parse(await readRuns(RUNNER_REPLACEMENT_RUN_LIST_REQUEST));
    await assertSessionProcessCurrent();
    return runs.some(isExecutionRunActive);
  };
  const activityChanges = createExecutionRunLiveWorkProducer();
  while (!signal.aborted) {
    const observation = new AbortController();
    const changed = waitForChangeOrDeadline({ signal: AbortSignal.any([signal, observation.signal]),
      waitForChange: waiting => new Promise<void>(resolve => {
        const unsubscribe = activityChanges.subscribe(() => resolve());
        waiting.addEventListener('abort', () => { unsubscribe(); resolve(); }, { once: true });
        if (waiting.aborted) { unsubscribe(); resolve(); }
      }),
    });
    try {
      let working = await readActive();
      if (!working && admission) {
        if (!await admission.prepare()) return false;
        // A Run may have started before receiving admission closed.
        working = await readActive();
      }
      if (working) await admission?.release();
      if (!working) {
        // Leave foreground input on the old account until the Run settles.
        await holdInput?.();
        acknowledgeBoundary?.();
        return onWorkingRun ? true : readForegroundActivity() ?? true;
      }
      // Foreground input remains available while a background Run is working.
      acknowledgeBoundary?.();
      onWorkingRun?.();
      if (!onWorkingRun && !holdInput && readForegroundActivity()) return 'turn_in_progress';
      if (await changed === 'aborted') return 'activity_observation_unavailable';
    } finally { observation.abort(); }
  }
  return 'activity_observation_unavailable';
}
