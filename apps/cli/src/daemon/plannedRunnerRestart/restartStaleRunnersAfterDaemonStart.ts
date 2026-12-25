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

type RunnerMoveInput = Readonly<{
  isShuttingDown: () => boolean;
  restart: () => Omit<RestartAllInput, 'mode' | 'reason' | 'shouldContinue'>;
  /** What the runners report about their work. */
  liveWork: Pick<ReturnType<typeof createSessionLiveWorkProducer>, 'read' | 'subscribe'>;
  logDebug: (message: string, payload?: unknown) => void;
  logWarn: (message: string, payload?: unknown) => void;
}>;

/** Moves idle runners now and each one at work as soon as it is idle: the outdated ones, or all with `withoutSignIn`. */
function createRunnerMove(input: RunnerMoveInput) {
  const ask = async (trackedSessions: readonly TrackedSession[], withoutSignIn = false) => {
    const result = await restartAllSessionRunnersOnCurrentRuntime({
      ...input.restart(),
      // A Session its person has stopped is not opened again.
      trackedSessions: trackedSessions.filter(tracked => tracked.stopRequestedAtMs === undefined),
      ...(withoutSignIn ? { mode: 'force_current_cli', reason: 'daemon_restart_session_runners' } as const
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
  const askAgainWhenIdle = (tracked: TrackedSession, withoutSignIn: boolean): void => {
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
      const result = await ask([tracked], withoutSignIn);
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
  return async (trackedSessions: readonly TrackedSession[], withoutSignIn = false) => {
    const result = await ask(trackedSessions, withoutSignIn);
    for (const tracked of trackedSessions) if (canMoveLater(result, tracked.happySessionId)) askAgainWhenIdle(tracked, withoutSignIn);
    return result;
  };
}

/**
 * Somebody's access to this Machine changed. A Session that began with its person's sign-in can run without it since their
 * access was Restricted, and its runner takes none later. Once their access is Full again it ends at rest, so the person's
 * next message starts it with one. `readFullAccess` names the people with Full access here now.
 */
export async function endRunnersWithoutTheirSignIn(input: RunnerMoveInput, readFullAccess: () => Promise<ReadonlySet<string>>): Promise<void> {
  const without = input.restart().trackedSessions.filter(tracked => startsOnlyByItsPerson(tracked)
    && tracked.scopedSessionRequester.start?.binding.sealsRequesterSignIn === true && !tracked.requesterSessionRuntimeContext);
  if (without.length === 0 || input.isShuttingDown()) return;
  await readFullAccess().then(async full => {
    const mayHaveOne = without.filter(tracked => full.has(tracked.scopedSessionRequester!.attribution.accountId));
    if (mayHaveOne.length > 0) await createRunnerMove(input)(mayHaveOne, true);
  }).catch((error: unknown) => input.logWarn('[DAEMON RUN] Runners without their person\'s sign-in could not be ended', {
    error: error instanceof Error ? error.message : String(error) }));
}

export async function restartStaleRunnersAfterDaemonStart(input: RunnerMoveInput & Readonly<{
  readSettings: () => Promise<Pick<Settings, 'restartSessionRunnersOnUpdate'>>;
  /** The Account key arrived while the previous daemon ran: the runners it left behind hold a sign-in without it. */
  accountKeyReceived?: boolean;
}>): Promise<RestartStaleRunnersAfterDaemonStartOutcome> {
  // The Session host hands its own Sessions over to a new one. A runner in a terminal of its own moves here.
  const isWithoutAccountKey = (tracked: TrackedSession): boolean => input.accountKeyReceived === true
    && tracked.reattachedFromDiskMarker === true && !tracked.hostedSession && !startsOnlyByItsPerson(tracked);
  const move = createRunnerMove(input);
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
