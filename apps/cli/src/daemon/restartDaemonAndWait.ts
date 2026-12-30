import type { DaemonHomeRouteObservation } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { readDaemonStartBlockedByHome } from '@/daemon/homeRouteStatus';
import {
  checkIfDaemonRunningAndCleanupStaleState,
  inspectDaemonRunningStateAndCleanupStaleState,
  isDaemonStopIncompleteError,
  restartAllDaemonSessionRunners,
  stopDaemon,
} from '@/daemon/controlClient';
import type {
  DaemonRunningInspection,
  DaemonSessionRunnerRestartMode,
  DaemonStopResult,
  DaemonStopIncompleteError,
  RestartAllDaemonSessionRunnersResult,
} from '@/daemon/controlClient';
import { spawnDetachedDaemonStartSync } from '@/daemon/runtime/spawnDetachedDaemonStartSync';
import { readDaemonStartWaitPollMs, readDaemonStartWaitTimeoutMs } from '@/daemon/startupWaitDefaults';
import {
  hasObservableDaemonStartProcessExited,
  hasObservableDaemonStartProcessRunning,
  waitForDaemonRunningWithinBudget,
} from '@/daemon/waitForDaemonRunningWithinBudget';
import { readPositiveIntEnv } from '@/utils/readPositiveIntEnv';

const DEFAULT_DAEMON_RESTART_STABILITY_TIMEOUT_MS = 2_000;

function resolveDaemonIdentityFingerprint(
  inspection: Awaited<ReturnType<typeof inspectDaemonRunningStateAndCleanupStaleState>>,
): string | null {
  if (inspection.status !== 'running') {
    return null;
  }

  const { state } = inspection;
  return [
    state.pid,
    state.startedAt ?? '',
    state.httpPort ?? '',
    state.controlToken ?? '',
    state.startedWithCliVersion ?? '',
    state.startedWithPublicReleaseChannel ?? '',
  ].join('|');
}

export type RestartDaemonAndWaitParams = Readonly<{
  stopSessions?: boolean;
  takeover?: boolean;
  restartSessionRunners?: boolean;
  restartSessionRunnersMode?: DaemonSessionRunnerRestartMode;
  signal?: AbortSignal;
}>;

/** Which half of the restart did not complete. */
export type DaemonRestartFailedPhase = 'stop' | 'start' | 'session-runners';

/** The daemon lifecycle state observed at the moment the restart gave up. */
export type DaemonRestartObservedDaemonStatus = DaemonRunningInspection['status'];

export type RestartDaemonAndWaitFailure = Readonly<{
  ok: false;
  failedPhase: DaemonRestartFailedPhase;
  daemonStatusAfterFailure: DaemonRestartObservedDaemonStatus;
  /** Why the replacement waits for its Home, when that is what the restart ended on. */
  homeRoute?: DaemonHomeRouteObservation;
  stopError?: DaemonStopIncompleteError;
  launchError?: string;
  stopMethod?: 'force';
  sessionRunnerRestart?: RestartAllDaemonSessionRunnersResult;
}>;

export type RestartDaemonAndWaitResult =
  | Readonly<{ ok: true; stopMethod?: 'force'; sessionRunnerRestart?: RestartAllDaemonSessionRunnersResult }>
  | RestartDaemonAndWaitFailure;

async function observeDaemonStatus(): Promise<DaemonRestartObservedDaemonStatus> {
  try {
    return (await inspectDaemonRunningStateAndCleanupStaleState()).status;
  } catch {
    // The lifecycle state could not be read at all, which is not evidence of a running daemon.
    return 'not-running';
  }
}

/**
 * A restart tears the previous daemon down before it can prove the replacement is up, so a failure
 * can leave the machine with no daemon at all. The failure therefore has to carry the phase that
 * failed and the state the command is leaving behind; a bare `ok: false` reads as "nothing happened"
 * and is what left an operator daemonless without being told (`F-DAEMON-6`).
 */
async function restartFailed(params: Readonly<{
  failedPhase: DaemonRestartFailedPhase;
  observedStatus?: DaemonRestartObservedDaemonStatus;
  stopMethod?: 'force';
  sessionRunnerRestart?: RestartAllDaemonSessionRunnersResult;
  homeRoute?: DaemonHomeRouteObservation;
  stopError?: DaemonStopIncompleteError;
  launchError?: string;
}>): Promise<RestartDaemonAndWaitFailure> {
  return {
    ok: false,
    failedPhase: params.failedPhase,
    daemonStatusAfterFailure: params.observedStatus ?? await observeDaemonStatus(),
    ...(params.stopMethod ? { stopMethod: params.stopMethod } : {}),
    ...(params.homeRoute ? { homeRoute: params.homeRoute } : {}),
    ...(params.stopError ? { stopError: params.stopError } : {}),
    ...(params.launchError === undefined ? {} : { launchError: params.launchError }),
    ...(params.sessionRunnerRestart ? { sessionRunnerRestart: params.sessionRunnerRestart } : {}),
  };
}

export async function restartDaemonAndWait(params: RestartDaemonAndWaitParams = {}): Promise<RestartDaemonAndWaitResult> {
  const previousDaemon = await inspectDaemonRunningStateAndCleanupStaleState();
  const previousIdentityFingerprint = resolveDaemonIdentityFingerprint(previousDaemon);

  let stopResult: DaemonStopResult;
  try {
    stopResult = await stopDaemon({
      stopSessions: params.stopSessions,
      ...(params.signal ? { signal: params.signal } : {}),
    });
  } catch (error) {
    // An incomplete stop may still own the lifecycle lock and process-local custody.
    return await restartFailed({
      failedPhase: 'stop',
      ...(isDaemonStopIncompleteError(error) ? { stopError: error } : {}),
    });
  }
  const stopMethod = stopResult.status === 'stopped' && stopResult.method === 'force' ? stopResult.method : undefined;

  const env = { ...process.env };
  if (params.takeover === false) delete env.HAPPIER_DAEMON_TAKEOVER;
  else env.HAPPIER_DAEMON_TAKEOVER = '1';
  let child: Awaited<ReturnType<typeof spawnDetachedDaemonStartSync>>;
  try {
    child = await spawnDetachedDaemonStartSync({ startupSource: 'self-restart', env });
  } catch (error) {
    return await restartFailed({
      failedPhase: 'start',
      stopMethod,
      launchError: error instanceof Error ? error.message : String(error),
    });
  }
  child.unref();

  const timeoutMs = readDaemonStartWaitTimeoutMs();
  const pollMs = readDaemonStartWaitPollMs();
  let homeRoute: DaemonHomeRouteObservation | undefined;
  const started = await waitForDaemonRunningWithinBudget({
    isRunning: () => checkIfDaemonRunningAndCleanupStaleState(),
    shouldAbort: async () => {
      homeRoute = readDaemonStartBlockedByHome(await inspectDaemonRunningStateAndCleanupStaleState());
      return homeRoute !== undefined || hasObservableDaemonStartProcessExited(child);
    },
    isStillStarting: () => hasObservableDaemonStartProcessRunning(child),
    timeoutMs,
    pollMs,
  });
  if (!started) {
    return await restartFailed({ failedPhase: 'start', stopMethod, homeRoute });
  }

  const stabilityTimeoutMs = readPositiveIntEnv(
    'HAPPIER_DAEMON_RESTART_STABILITY_TIMEOUT_MS',
    DEFAULT_DAEMON_RESTART_STABILITY_TIMEOUT_MS,
  );
  if (stabilityTimeoutMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(1, stabilityTimeoutMs)));
  }

  const stableInspection = await inspectDaemonRunningStateAndCleanupStaleState();
  if (stableInspection.status !== 'running') {
    return await restartFailed({ failedPhase: 'start', observedStatus: stableInspection.status, stopMethod });
  }

  if (previousIdentityFingerprint) {
    const currentIdentityFingerprint = resolveDaemonIdentityFingerprint(stableInspection);
    // A daemon is running, but it is still the previous one: the replacement never took over.
    if (!currentIdentityFingerprint || currentIdentityFingerprint === previousIdentityFingerprint) {
      return await restartFailed({ failedPhase: 'start', observedStatus: stableInspection.status, stopMethod });
    }
  }

  let sessionRunnerRestart: RestartAllDaemonSessionRunnersResult | undefined;
  if (params.restartSessionRunners === true) {
    try {
      sessionRunnerRestart = await restartAllDaemonSessionRunners({
        mode: params.restartSessionRunnersMode ?? 'force_current_cli',
        dryRun: false,
        reason: 'daemon_restart_session_runners',
      }, { signal: params.signal });
      if (!sessionRunnerRestart.ok || sessionRunnerRestart.failedCount > 0) {
        return await restartFailed({
          failedPhase: 'session-runners',
          observedStatus: stableInspection.status,
          stopMethod,
          sessionRunnerRestart,
        });
      }
    } catch {
      return await restartFailed({ failedPhase: 'session-runners', observedStatus: stableInspection.status, stopMethod });
    }
  }

  return {
    ok: true,
    ...(stopMethod ? { stopMethod } : {}),
    ...(sessionRunnerRestart ? { sessionRunnerRestart } : {}),
  };
}
