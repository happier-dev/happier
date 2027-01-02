import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import { projectSessionLiveWorkItems, readSessionLiveWorkEligibility } from '@/agent/runtime/session/input/sessionLiveWorkEligibility';
import type { StopSessionOptions } from '../sessions/stopSession';
import { isTerminalHostPhysicallyRetiredStopResult, type StopSessionResult } from '../sessions/stopSessionContract';
import type { TrackedSession } from '../types';
import type { RestartSessionRunnerCompletion } from './restartSessionRunnerOnCurrentRuntime';
import type { PlannedRunnerRestartNotSignaledReason, PlannedRunnerRestartSignalGateResult } from './types';

/**
 * Renews the runner of a Session that only its person can start. This Machine holds nothing to start it with, so
 * once it is idle its outdated runner ends, and the person's next message or Resume starts it on the current version.
 */
export async function endRunnerForItsPerson(input: Readonly<{
  sessionId: string;
  tracked: TrackedSession;
  canSignal?: () => PlannedRunnerRestartSignalGateResult | Promise<PlannedRunnerRestartSignalGateResult>;
  readLiveWork: () => Promise<SessionInputLiveWork>;
  stopSession: (sessionId: string, options: StopSessionOptions) => Promise<StopSessionResult>;
}>): Promise<Readonly<{
  signaled: boolean;
  notSignaledReason?: PlannedRunnerRestartNotSignaledReason;
  completion?: RestartSessionRunnerCompletion;
}>> {
  const { tracked } = input;
  let refusal: PlannedRunnerRestartNotSignaledReason | undefined;
  const result = await input.stopSession(input.sessionId, {
    keepsAutomaticRecovery: true,
    expectedTrackedRunner: { tracked, sessionRunnerPid: tracked.sessionRunnerPid,
      processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash },
    beforeSignalExactTrackedRunner: async () => {
      const gate = await input.canSignal?.() ?? true;
      if (gate !== true) refusal = gate || 'superseded';
      else {
        const work = await input.readLiveWork().catch(() => null);
        const idle = work ? readSessionLiveWorkEligibility(projectSessionLiveWorkItems(work)) : null;
        if (!idle?.eligible) refusal = idle?.reasons.some(reason => reason.kind !== 'activity_unknown')
          ? 'activity_in_progress' : 'activity_observation_unavailable';
      }
      return refusal === undefined;
    },
  });
  if (refusal) return { signaled: false, notSignaledReason: refusal };
  return { signaled: true, completion: isTerminalHostPhysicallyRetiredStopResult(result) ? { ok: true }
    : { ok: false, status: 'stop_failed', diagnostics: { stopStatus: result.status } } };
}
