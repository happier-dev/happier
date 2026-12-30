import type { TrackedSession } from '../types';
import type { ProcessRunState } from '../processRunState';
import { resolveTrackedSessionRunnerIdentity, sameTrackedSessionRunnerIdentity } from './sessionReportCorrelation';
import { waitForTrackedRunnerProcessesExit } from './waitForTrackedRunnerProcessesExit';
import {
  trackSession,
  isCurrentTrackedSession,
  type ReadonlyTrackedSessionMap,
  type SessionTrackingKey,
  type TrackedSessionMap,
} from '@/daemon/sessions/sessionTrackingKey';

type ExitObservation = Readonly<{
  reason: 'process-missing';
  code: null;
  signal: null;
  trackingKey: SessionTrackingKey;
}>;

function trackedSessionMatchesExistingSessionId(trackedSession: TrackedSession, sessionId: string): boolean {
  if (trackedSession.happySessionId === sessionId) return true;

  const existingSessionId =
    trackedSession.spawnOptions && typeof trackedSession.spawnOptions.existingSessionId === 'string'
      ? trackedSession.spawnOptions.existingSessionId.trim()
      : '';
  return existingSessionId === sessionId;
}

function collectStopRequestedMatchingRunners(params: Readonly<{
  sessionId: string;
  trackedSessionsByKey: ReadonlyTrackedSessionMap;
}>): TrackedSessionMap {
  const runners = new Map<SessionTrackingKey, TrackedSession>();
  for (const trackedSession of params.trackedSessionsByKey.values()) {
    if (!trackedSessionMatchesExistingSessionId(trackedSession, params.sessionId)) {
      continue;
    }
    if (typeof trackedSession.stopRequestedAtMs === 'number' && Number.isFinite(trackedSession.stopRequestedAtMs)) {
      trackSession(runners, trackedSession);
    }
  }
  return runners;
}

export async function waitForExistingSessionExitIfStopRequested(params: Readonly<{
  sessionId: string;
  trackedSessionsByKey: ReadonlyTrackedSessionMap;
  expectedRunners?: readonly Readonly<{ tracked: TrackedSession; identity: NonNullable<ReturnType<typeof resolveTrackedSessionRunnerIdentity>> }>[];
  readRunState?: (pid: number) => Promise<ProcessRunState>;
  timeoutMs: number;
  pollIntervalMs: number;
  onExitObserved?: (pid: number, exit: ExitObservation) => void | Promise<void>;
}>): Promise<void> {
  const normalizedSessionId = String(params.sessionId ?? '').trim();
  if (!normalizedSessionId) return;

  const initialMatchingRunners = collectStopRequestedMatchingRunners({
    sessionId: normalizedSessionId,
    trackedSessionsByKey: params.trackedSessionsByKey,
  });
  if (initialMatchingRunners.size === 0) return;
  const captured = params.expectedRunners?.filter(({ tracked, identity }) =>
    initialMatchingRunners.get(tracked.trackingKey) === tracked
    && sameTrackedSessionRunnerIdentity(resolveTrackedSessionRunnerIdentity(tracked), identity)
  ) ?? Array.from(initialMatchingRunners.values()).flatMap((tracked) => {
    const identity = resolveTrackedSessionRunnerIdentity(tracked);
    return identity ? [{ tracked, identity }] : [];
  });
  if (captured.length === 0) return;
  const onExitObserved = params.onExitObserved;

  // Serviceability is not death proof: paused or identity-unknown runners must retain custody.
  await waitForTrackedRunnerProcessesExit({
    runners: captured.map(({ tracked, identity }) => ({
      pid: identity.pid,
      identity,
      childProcess: tracked.childProcess?.pid === identity.pid ? tracked.childProcess : undefined,
    })),
    timeoutMs: params.timeoutMs,
    pollIntervalMs: params.pollIntervalMs,
    readRunState: params.readRunState,
    onExitObserved: onExitObserved ? async (pid, exit) => {
      for (const { tracked, identity } of captured) {
        if (pid !== identity.pid || !isCurrentTrackedSession(params.trackedSessionsByKey, tracked)) continue;
        if (!sameTrackedSessionRunnerIdentity(resolveTrackedSessionRunnerIdentity(tracked), identity)) continue;
        await onExitObserved(tracked.pid, { ...exit, trackingKey: tracked.trackingKey });
      }
    } : undefined,
  });
}
