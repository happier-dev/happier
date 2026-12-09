import type { PersistedTakeoverAdmissionWaitRegistration } from '../spawn/persistedTakeoverAdmission';
import { isPidPresent } from '@happier-dev/cli-common/process';

import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { logger } from '@/ui/logger';
import type { ChildExit } from './onChildExited';
import type { TrackedSession } from '../types';
import { waitForSessionWebhook, type SessionWebhookCompletion } from '../spawn/waitForSessionWebhook';
import { trackedSessionsForProcess, type SessionTrackingKey, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';

type VisibleConsoleExitEntry = {
  trackingKey: SessionTrackingKey;
  getCurrentPid: () => number;
  trackedSessionsByKey?: TrackedSessionMap;
  onChildExited: (pid: number, exit: ChildExit) => void | Promise<void>;
  exitObserved: boolean;
  stopped: boolean;
  unregister: () => void;
};

type SharedPollerBucket = {
  entries: Set<VisibleConsoleExitEntry>;
  interval: ReturnType<typeof setInterval>;
};

// Share one poller timer per (daemon tracked-session map, poll cadence) so N active
// visible-console sessions never spawn N independent setInterval timers.
const sharedPollersBySessionMap = new WeakMap<TrackedSessionMap, Map<number, SharedPollerBucket>>();

function pollVisibleConsoleEntry(entry: VisibleConsoleExitEntry): void {
  if (entry.stopped) return;
  if (entry.trackedSessionsByKey && !entry.trackedSessionsByKey.has(entry.trackingKey)) {
    entry.unregister();
    return;
  }
  const currentPid = entry.getCurrentPid();
  // Only proof of absence retires the session. A pid we may not signal is still running, and
  // reporting `process-exited` for it would tear down a live console session.
  if (isPidPresent(currentPid)) return;
  if (entry.exitObserved) return;
  entry.exitObserved = true;
  void (async () => {
    try {
      await entry.onChildExited(currentPid, {
        reason: 'process-missing', code: null, signal: null,
      });
    } catch (error) {
      logger.infoFile('[DAEMON RUN] Visible console process observation could not complete; retaining startup custody', { pid: currentPid, error });
    } finally {
      if (entry.stopped) return;
      // The exit owner settles startup custody and transfers or retires tracking.
      // A missing launcher alone is not an observed runner exit.
      if (entry.trackedSessionsByKey && trackedSessionsForProcess(entry.trackedSessionsByKey, entry.getCurrentPid()).length === 0) {
        entry.unregister();
      } else {
        entry.exitObserved = false;
      }
    }
  })();
}

function registerVisibleConsoleEntry(
  pollMs: number,
  trackedSessionsByKey: TrackedSessionMap | undefined,
  entry: VisibleConsoleExitEntry,
): void {
  if (!trackedSessionsByKey) {
    const interval = setInterval(() => {
      pollVisibleConsoleEntry(entry);
    }, pollMs);
    if (typeof interval.unref === 'function') interval.unref();
    entry.unregister = () => {
      if (entry.stopped) return;
      entry.stopped = true;
      clearInterval(interval);
    };
    return;
  }

  let byCadence = sharedPollersBySessionMap.get(trackedSessionsByKey);
  if (!byCadence) {
    byCadence = new Map<number, SharedPollerBucket>();
    sharedPollersBySessionMap.set(trackedSessionsByKey, byCadence);
  }
  let bucket = byCadence.get(pollMs);
  if (!bucket) {
    const entries = new Set<VisibleConsoleExitEntry>();
    const interval = setInterval(() => {
      for (const current of [...entries]) {
        pollVisibleConsoleEntry(current);
      }
    }, pollMs);
    if (typeof interval.unref === 'function') interval.unref();
    bucket = { entries, interval };
    byCadence.set(pollMs, bucket);
  }
  const activeBucket = bucket;
  const cadenceMap = byCadence;
  activeBucket.entries.add(entry);
  entry.unregister = () => {
    if (entry.stopped) return;
    entry.stopped = true;
    activeBucket.entries.delete(entry);
    if (activeBucket.entries.size === 0) {
      clearInterval(activeBucket.interval);
      if (cadenceMap.get(pollMs) === activeBucket) cadenceMap.delete(pollMs);
    }
  };
}

export function waitForVisibleConsoleSessionWebhook(params: Readonly<{
  trackingKey: SessionTrackingKey;
  pid: number;
  pollMs: number;
  spawnAwaiterByKey: Map<SessionTrackingKey, (session: TrackedSession) => void>;
  spawnResultResolverByKey: Map<SessionTrackingKey, (result: SpawnSessionResult) => void>;
  spawnWebhookTimeoutByKey: Map<SessionTrackingKey, ReturnType<typeof setTimeout>>;
  takeoverAdmission?: PersistedTakeoverAdmissionWaitRegistration;
  trackedSessionsByKey?: TrackedSessionMap;
  onChildExited: (pid: number, exit: ChildExit) => void | Promise<void>;
  onSuccess?: (session: TrackedSession) => void | Promise<void>;
}>): SessionWebhookCompletion {
  const { pid, pollMs, spawnAwaiterByKey, spawnResultResolverByKey, spawnWebhookTimeoutByKey, onChildExited } = params;
  let entry: VisibleConsoleExitEntry | undefined;
  const completion = waitForSessionWebhook({
    trackingKey: params.trackingKey, pid, spawnAwaiterByKey, takeoverAdmission: params.takeoverAdmission,
    spawnResultResolverByKey, spawnWebhookTimeoutByKey,
    trackedSessionsByKey: params.trackedSessionsByKey, onSuccess: params.onSuccess,
    timeoutErrorMessage: `Session webhook timeout for PID ${pid}`,
    onTimeout: () => { entry?.unregister(); },
  });
  entry = {
    trackingKey: params.trackingKey,
    getCurrentPid: completion.getCurrentPid,
    trackedSessionsByKey: params.trackedSessionsByKey,
    onChildExited,
    exitObserved: false,
    stopped: false,
    unregister: () => {},
  };
  registerVisibleConsoleEntry(pollMs, params.trackedSessionsByKey, entry);

  return completion;
}
