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
  stopSession: (sessionId: string) => Promise<unknown>;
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
  const inFlight = new Set<string>();

  const recordActivity = (sessionId: string): void => {
    lastActivityAtMs.set(sessionId, deps.nowMs());
  };

  const tick = async (): Promise<void> => {
    const minutes = deps.readIdleStopMinutes();
    const now = deps.nowMs();
    const seen = new Set<string>();
    const due: string[] = [];
    for (const tracked of deps.listTrackedSessions()) {
      const sessionId = tracked.sessionId?.trim();
      if (!sessionId) continue;
      seen.add(sessionId);
      const last = lastActivityAtMs.get(sessionId);
      if (last === undefined || tracked.activeTurnId) {
        lastActivityAtMs.set(sessionId, now);
        continue;
      }
      if (!minutes || minutes <= 0 || tracked.stopRequested || inFlight.has(sessionId)) continue;
      if (now - last >= minutes * 60_000) due.push(sessionId);
    }
    for (const sessionId of lastActivityAtMs.keys()) {
      if (!seen.has(sessionId)) lastActivityAtMs.delete(sessionId);
    }
    for (const sessionId of due) {
      inFlight.add(sessionId);
      try {
        if (await deps.confirmIdle(sessionId)) {
          lastActivityAtMs.delete(sessionId);
          await deps.stopSession(sessionId);
        } else {
          lastActivityAtMs.set(sessionId, deps.nowMs());
        }
      } catch (error) {
        lastActivityAtMs.set(sessionId, deps.nowMs());
        deps.onError?.(sessionId, error);
      } finally {
        inFlight.delete(sessionId);
      }
    }
  };

  return { recordActivity, tick };
}
