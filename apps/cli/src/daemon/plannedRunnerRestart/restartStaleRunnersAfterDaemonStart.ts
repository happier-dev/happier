import type { Settings } from '@/persistence';

import type { createSessionLiveWorkProducer } from '../lifecycle/sessionLiveWorkProducer';
import { startsOnlyByItsPerson } from '../sessionEncryption/requesterSessionAccountContextCustody';
import { hasFinishedItsWork } from '../sessions/requesterSessionAccessLossEnd';
import type { TrackedSession } from '../types';
import { restartAllSessionRunnersOnCurrentRuntime } from './restartSessionRunnerOnCurrentRuntime';

type RestartAllInput = Parameters<typeof restartAllSessionRunnersOnCurrentRuntime>[0];
export type RestartStaleRunnersAfterDaemonStartOutcome =
  | Readonly<{ status: 'disabled' | 'shutting_down' | 'failed' }>
  | Readonly<{ status: 'completed'; result: Awaited<ReturnType<typeof restartAllSessionRunnersOnCurrentRuntime>> }>;

export async function restartStaleRunnersAfterDaemonStart(input: Readonly<{
  readSettings: () => Promise<Pick<Settings, 'restartSessionRunnersOnUpdate'>>;
  isShuttingDown: () => boolean;
  restart: () => Omit<RestartAllInput, 'mode' | 'reason' | 'shouldContinue'>;
  /** What the runners report about their work. */
  liveWork: Pick<ReturnType<typeof createSessionLiveWorkProducer>, 'read' | 'subscribe'>;
  logDebug: (message: string, payload?: unknown) => void;
  logWarn: (message: string, payload?: unknown) => void;
}>): Promise<RestartStaleRunnersAfterDaemonStartOutcome> {
  const ask = async (trackedSessions: readonly TrackedSession[]) => {
    const result = await restartAllSessionRunnersOnCurrentRuntime({
      ...input.restart(),
      trackedSessions,
      mode: 'if_stale',
      reason: 'restart_session_runners_on_update_config',
      shouldContinue: () => !input.isShuttingDown(),
    });
    const summary = {
      requestedCount: result.requestedCount, restartedCount: result.restartedCount,
      skippedCount: result.skippedCount, failedCount: result.failedCount,
      results: result.results.map(entry => ({ sessionId: entry.sessionId, status: entry.status,
        ...(entry.reasonCode ? { reasonCode: entry.reasonCode } : {}) })),
    };
    if (result.failedCount > 0) input.logWarn('[DAEMON RUN] Automatic startup runner refresh had failures', summary);
    else input.logDebug('[DAEMON RUN] Automatic startup runner refresh finished', summary);
    return result;
  };
  const canMoveLater = (result: Awaited<ReturnType<typeof ask>>, sessionId: string | undefined): boolean =>
    result.results.some(entry => entry.sessionId === sessionId && (entry.status === 'busy' || entry.status === 'partial_failure'));
  // A runner at work keeps it and is asked again when it reports that it is idle, once for each such report.
  const askAgainWhenIdle = (tracked: TrackedSession): void => {
    let asked = false;
    let ended = false;
    let looking = Promise.resolve();
    const end = (): void => { ended = true; unsubscribe(); };
    const look = async (): Promise<void> => {
      if (ended) return;
      const { items } = await input.liveWork.read('changed');
      if (input.isShuttingDown() || !items.some(item => item.ownerRef === tracked)) return end();
      if (!hasFinishedItsWork(items, tracked)) { asked = false; return; }
      if (asked) return;
      asked = true;
      const result = await ask([tracked]);
      if (!canMoveLater(result, tracked.happySessionId)) return end();
      // It took up work in between, so its next idle report counts anew.
      if (result.results.some(entry => entry.status === 'busy')) asked = false;
    };
    const wake = (): void => {
      looking = looking.then(look).catch((error: unknown) => input.logWarn('[DAEMON RUN] Automatic startup runner refresh failed', {
        error: error instanceof Error ? error.message : String(error),
      }));
    };
    const unsubscribe = input.liveWork.subscribe(wake, tracked.happySessionId);
    // The pass takes its time over many runners: this one can be idle again already.
    wake();
  };
  try {
    const settings = await input.readSettings();
    if (input.isShuttingDown()) return { status: 'shutting_down' } as const;
    // The setting covers runners outside the Session host, whose Sessions move to a new version by themselves.
    // A Session only its person can start never runs in that host, so it moves here.
    const all = input.restart().trackedSessions;
    const trackedSessions = settings.restartSessionRunnersOnUpdate === true ? all : all.filter(startsOnlyByItsPerson);
    if (settings.restartSessionRunnersOnUpdate !== true && trackedSessions.length === 0) return { status: 'disabled' } as const;
    const result = await ask(trackedSessions);
    for (const tracked of trackedSessions) if (canMoveLater(result, tracked.happySessionId)) askAgainWhenIdle(tracked);
    return { status: 'completed', result } as const;
  } catch (error) {
    input.logWarn('[DAEMON RUN] Automatic startup runner refresh failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return { status: 'failed' } as const;
  }
}
