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
  /** The Account key arrived while the previous daemon ran: the runners it left behind hold a sign-in without it. */
  accountKeyReceived?: boolean;
  restart: () => Omit<RestartAllInput, 'mode' | 'reason' | 'shouldContinue'>;
  /** What the runners report about their work. */
  liveWork: Pick<ReturnType<typeof createSessionLiveWorkProducer>, 'read' | 'subscribe'>;
  logDebug: (message: string, payload?: unknown) => void;
  logWarn: (message: string, payload?: unknown) => void;
}>): Promise<RestartStaleRunnersAfterDaemonStartOutcome> {
  // The Session host hands its own Sessions over to a new one. A runner in a terminal of its own moves here.
  const isWithoutAccountKey = (tracked: TrackedSession): boolean => input.accountKeyReceived === true
    && tracked.reattachedFromDiskMarker === true && !tracked.hostedSession && !startsOnlyByItsPerson(tracked);
  const ask = async (trackedSessions: readonly TrackedSession[], withoutAccountKey = false) => {
    const result = await restartAllSessionRunnersOnCurrentRuntime({
      ...input.restart(),
      // A Session its person has stopped is not opened again.
      trackedSessions: trackedSessions.filter(tracked => tracked.stopRequestedAtMs === undefined),
      ...(withoutAccountKey ? { mode: 'force_current_cli', reason: 'daemon_restart_session_runners' } as const
        : { mode: 'if_stale', reason: 'restart_session_runners_on_update_config' } as const),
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
      const result = await ask([tracked], isWithoutAccountKey(tracked));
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
  const move = async (trackedSessions: readonly TrackedSession[], withoutAccountKey = false) => {
    const result = await ask(trackedSessions, withoutAccountKey);
    for (const tracked of trackedSessions) if (canMoveLater(result, tracked.happySessionId)) askAgainWhenIdle(tracked);
    return result;
  };
  try {
    const settings = await input.readSettings();
    if (input.isShuttingDown()) return { status: 'shutting_down' } as const;
    // The setting covers runners outside the Session host, whose Sessions move to a new version by themselves.
    // A Session only its person can start never runs in that host, so it moves here.
    const all = input.restart().trackedSessions;
    const withoutAccountKey = all.filter(isWithoutAccountKey);
    if (withoutAccountKey.length > 0) await move(withoutAccountKey, true);
    const trackedSessions = (settings.restartSessionRunnersOnUpdate === true ? all : all.filter(startsOnlyByItsPerson))
      .filter(tracked => !withoutAccountKey.includes(tracked));
    if (settings.restartSessionRunnersOnUpdate !== true && trackedSessions.length === 0) return { status: 'disabled' } as const;
    return { status: 'completed', result: await move(trackedSessions) } as const;
  } catch (error) {
    input.logWarn('[DAEMON RUN] Automatic startup runner refresh failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    return { status: 'failed' } as const;
  }
}
