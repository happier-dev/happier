import type { StopSessionResult } from '../stopSessionContract';

export type IdleStopTrackedSession = {
  sessionId: string | null;
  activeTurnId?: string;
  stopRequested?: boolean;
};

export type IdleSessionStopSupervisorDeps = Readonly<{
  nowMs: () => number;
  /** Positive minutes enable idle stop; null, zero or negative disables it. */
  readIdleStopMinutes: () => number | null;
  listTrackedSessions: () => Iterable<IdleStopTrackedSession>;
  /** One server read: true only when the canonical Session row confirms it is idle and stoppable. */
  confirmIdle: (sessionId: string) => Promise<boolean>;
  stopSession: (sessionId: string) => Promise<StopSessionResult>;
  onError?: (sessionId: string, error: unknown) => void;
}>;

export type IdleSessionStopSupervisor = Readonly<{
  /** Restart a session's idle clock (turn starts/ends, spawn, reattach). */
  recordActivity: (sessionId: string) => void;
  tick: () => Promise<void>;
}>;

/**
 * Stops daemon-tracked sessions that stay idle for the configured period, through the
 * daemon's normal Stop (never archive), so usage-limit recovery and wake-on-message keep
 * working. The idle clock is local; the server is read only once a session's clock has run
 * out, and a session that is not confirmed idle waits another full period before the next read.
 */
export function createIdleSessionStopSupervisor(deps: IdleSessionStopSupervisorDeps): IdleSessionStopSupervisor {
  const lastActivityAtMs = new Map<string, number>();
  // Bumped on every activity, so a confirmation that raced a turn can be recognised as stale.
  const activityVersion = new Map<string, number>();
  // A failed signal leaves the Stop ownership marker set. Retry only stops started here.
  const retryingStop = new Set<string>();
  const inFlight = new Set<string>();

  const recordActivity = (sessionId: string): void => {
    lastActivityAtMs.set(sessionId, deps.nowMs());
    activityVersion.set(sessionId, (activityVersion.get(sessionId) ?? 0) + 1);
  };

  const enabledMinutes = (): number | null => {
    const minutes = deps.readIdleStopMinutes();
    return minutes && minutes > 0 ? minutes : null;
  };

  /** Re-read just before Stop: still tracked, still idle locally, still due under the current setting, no new activity. */
  const stillEligible = (sessionId: string, version: number): boolean => {
    const minutes = enabledMinutes();
    if (!minutes || activityVersion.get(sessionId) !== version) return false;
    for (const tracked of deps.listTrackedSessions()) {
      if (tracked.sessionId?.trim() !== sessionId) continue;
      if (tracked.activeTurnId || (tracked.stopRequested && !retryingStop.has(sessionId))) return false;
      // A retry completes a Stop this supervisor already started; the due check only gates new stops.
      if (retryingStop.has(sessionId)) return true;
      const last = lastActivityAtMs.get(sessionId);
      return last !== undefined && deps.nowMs() - last >= minutes * 60_000;
    }
    return false;
  };

  const tick = async (): Promise<void> => {
    const minutes = enabledMinutes();
    const now = deps.nowMs();
    const seen = new Set<string>();
    const due: Array<Readonly<{ sessionId: string; version: number }>> = [];
    for (const tracked of deps.listTrackedSessions()) {
      const sessionId = tracked.sessionId?.trim();
      if (!sessionId) continue;
      seen.add(sessionId);
      const last = lastActivityAtMs.get(sessionId);
      if (last === undefined || tracked.activeTurnId) {
        recordActivity(sessionId);
        continue;
      }
      if (!minutes || (tracked.stopRequested && !retryingStop.has(sessionId)) || inFlight.has(sessionId)) continue;
      if (retryingStop.has(sessionId) || now - last >= minutes * 60_000)
        due.push({ sessionId, version: activityVersion.get(sessionId) ?? 0 });
    }
    for (const sessionId of lastActivityAtMs.keys()) {
      if (!seen.has(sessionId)) {
        lastActivityAtMs.delete(sessionId);
        activityVersion.delete(sessionId);
        retryingStop.delete(sessionId);
      }
    }
    // Reserve every due session before the first await, so an overlapping tick skips it.
    for (const { sessionId } of due) inFlight.add(sessionId);
    for (const { sessionId, version } of due) {
      try {
        if (!stillEligible(sessionId, version)) continue;
        if (await deps.confirmIdle(sessionId) && stillEligible(sessionId, version)) {
          const result = await deps.stopSession(sessionId);
          if (result.status === 'incomplete' && result.reason === 'runner_signal_incomplete') {
            retryingStop.add(sessionId);
          } else {
            retryingStop.delete(sessionId);
            lastActivityAtMs.delete(sessionId);
            activityVersion.delete(sessionId);
          }
        } else if (activityVersion.get(sessionId) === version) {
          recordActivity(sessionId);
        }
      } catch (error) {
        recordActivity(sessionId);
        deps.onError?.(sessionId, error);
      } finally {
        inFlight.delete(sessionId);
      }
    }
  };

  return { recordActivity, tick };
}
