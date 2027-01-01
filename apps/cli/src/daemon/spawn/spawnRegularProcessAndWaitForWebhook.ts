import type { PersistedTakeoverAdmissionWaitRegistration } from './persistedTakeoverAdmission';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readSpawnSessionRefusalCode } from '@happier-dev/protocol/spawnSession';
import { isPidPresent } from '@happier-dev/cli-common/process';
import { startSessionLaunchPhase, type SessionLaunchPhaseStatus } from '@/session/creation/sessionLaunchTiming';
import { configuration } from '@/configuration';

import { buildChildExitBeforeWebhookFailure, sanitizeChildStderrTail, type CapturedChildStderr } from './childStderrDiagnostic';

import type { ChildExit } from '../sessions/onChildExited';
import type {
  RunnerAgentInvocationContext,
  TrackedSession,
} from '../types';
import type {
  RunnerAgentSessionBootstrapAuthorization,
} from '../agentRuntime/sessionBridgeAuthorization';
import type { HappyCliSubprocessLaunchOptions } from '@/utils/spawnHappyCLI';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';

import { buildSpawnChildProcessEnv } from './buildSpawnChildProcessEnv';
import { launchDetachedHappierProcess } from './launchDetachedHappierProcess';
import type { SessionHostAccountCurrentnessSource, DaemonSessionHost, HostedSessionHandle, NotifyInFlightHostLaunchCancellation } from '../sessionHost/daemonSessionHost';
import type { SessionAccountChangesCheckpoint } from '../../api/client/accountChangesCheckpoint';
import type { SessionHostLaunchRecordV1 } from '@/session/transport/rpc/localSessionRpcChannel';
import { readSessionRunnerStartingModeFromProcessCommand } from '../sessionRunnerRuntime/readSessionRunnerStartingMode';
import type { SpawnLifecycleCallbacks } from './createSpawnLifecycleCallbacks';
import {
  armSessionWebhookStartupCustody,
  resolveRejectedSpawnMarker,
  waitForSessionWebhook,
} from './waitForSessionWebhook';
import type { SpawnCommitRevalidation } from './spawnCommitRevalidation';
import type { ProviderStreamingSanitizer } from '@/providers/spawn/redaction';
import {
  completeStartupCancellationCleanup,
  resolveSpawnErrorAfterStartupCancellation,
  requestHostedStop,
  projectRetiredStartupLaunchResult,
  type CancelStartupLaunch,
} from './startupLaunchCancellation';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { createExactWindowsProcessCancellation } from '../platform/windows/windowsProcessCustody';
import type { SpawnFailureLimitsReader } from '@/processes/spawnFailure/classifySpawnFailure';
import { cleanupUnstartedLaunch } from './cleanupUnstartedLaunch';
import {
  SESSION_TRACKING_KEY_ENV,
  isCurrentTrackedSession,
  mintSessionTrackingKey,
  trackSession,
  untrackSession,
  type SessionTrackingKey,
  type TrackedSessionMap,
} from '@/daemon/sessions/sessionTrackingKey';

/** The process side of one spawned Session: its own runner, or its Session in the session host. */
type StartedSessionProcess = Readonly<{
  pid: number;
  readStderr(): CapturedChildStderr;
  flushDiagnostics(): void;
  onExit(listener: (
    code: number | null, signal: NodeJS.Signals | null, hostedEnd?: Awaited<HostedSessionHandle['ended']>,
  ) => void): void;
}> & (
  | Readonly<{ hosted: HostedSessionHandle; childProcess?: never; linuxLaunchUnit?: never }>
  | Readonly<{ hosted?: never; childProcess: ChildProcess; linuxLaunchUnit?: string; terminate(): Promise<void> }>
);

export async function spawnRegularProcessAndWaitForWebhook(params: Readonly<{
  args: readonly string[];
  directory: string;
  options: SpawnSessionOptions;
  trackedSpawnOptions: SpawnSessionOptions;
  normalizedExistingSessionId: string;
  /** Creation outcome of a Session the daemon committed before launch; its attaching runner reports none. */
  sessionCreationOutcome?: TrackedSession['sessionCreationOutcome'];
  effectiveResume: string;
  directoryCreated: boolean;
  extraEnvForChildWithMessage: Record<string, string>;
  unsetEnvKeys?: readonly string[];
  runnerAgentSessionBootstrapAuthorization?:
    RunnerAgentSessionBootstrapAuthorization | null;
  runnerAgentInvocationContext?: RunnerAgentInvocationContext | null;
  processEnv: NodeJS.ProcessEnv;
  trackedSessionsByKey: TrackedSessionMap;
  spawnAwaiterByKey: Map<SessionTrackingKey, (session: TrackedSession) => void>;
  spawnResultResolverByKey: Map<SessionTrackingKey, (result: SpawnSessionResult) => void>;
  spawnWebhookTimeoutByKey: Map<SessionTrackingKey, NodeJS.Timeout>;
  takeoverAdmission?: PersistedTakeoverAdmissionWaitRegistration;
  resolveCanonicalTrackedSessionId: (trackingKey: SessionTrackingKey) => string;
  onChildExited: (pid: number, exit: ChildExit) => void | Promise<void>;
  spawnLifecycleCallbacks: SpawnLifecycleCallbacks;
  cleanupSpawnResources: () => void | Promise<void>;
  logDebug: (message: string, payload?: unknown) => void;
  warn: (message: string) => void;
  sanitizeDiagnosticText?: (value: string) => string;
  createStreamingSanitizer?: () => ProviderStreamingSanitizer;
  revalidateBeforeCommit?: SpawnCommitRevalidation;
  runnerLaunchOptions?: HappyCliSubprocessLaunchOptions;
  memoryHighBytes?: number | null;
  readSpawnFailureLimits?: SpawnFailureLimitsReader;
  /** Placement: present when this headless Session joins the daemon's session host. */
  sessionHost?: DaemonSessionHost;
  releaseHostHold?: () => void;
  launchSignal?: AbortSignal;
  /** Releases the caller while a dispatched Add still owes the launch owner its outcome. */
  onInFlightHostLaunchCancellation?: NotifyInFlightHostLaunchCancellation;
  launchCorrelation?: Readonly<{ requestId?: string; operationId?: string }>;
  /** The Machine Account this launch was admitted under (session host launch record). */
  sessionHostLaunchAccount?: SessionHostLaunchRecordV1['account'];
  sessionHostRequesterSettings?: SessionHostLaunchRecordV1['requesterSettings'];
  sessionHostProtectedCurrentness?: SessionHostAccountCurrentnessSource;
  sessionHostAccountChangesCheckpoint?: SessionAccountChangesCheckpoint;
}>): Promise<SpawnSessionResult> {
  const sanitizeDiagnosticText = params.sanitizeDiagnosticText ?? ((value: string) => value);
  const trackingKey = mintSessionTrackingKey();
  const extraEnv = { ...params.extraEnvForChildWithMessage, [SESSION_TRACKING_KEY_ENV]: trackingKey };
  const correlation = { ...params.launchCorrelation, sessionId: params.normalizedExistingSessionId || undefined, trackingKey };
  const finishRunnerStart = startSessionLaunchPhase('runner_process_start', correlation);
  let launchMode = 'detached';
  let needsUnstartedCleanup = false;
  let runnerStartStatus: SessionLaunchPhaseStatus = 'failed';
  let runnerStartErrorCode: string | undefined;
  let started: StartedSessionProcess;
  let lateCancellation: Extract<SpawnSessionResult, { type: 'error' }> | undefined;
  try {
    if (params.sessionHost) {
      launchMode = params.sessionHost.isRunning?.() ? 'warm_host' : 'cold_host';
      // Placement: this Session joins the daemon's session host; no process is started for it when
      // the host already runs. The commit fence is the same as a runner launch's.
      const commitRefusal = await params.revalidateBeforeCommit?.() ?? null;
      if (commitRefusal) {
        runnerStartStatus = 'refused';
        return commitRefusal;
      }
      const sessionEnvironment = buildSpawnChildProcessEnv({
        ...(params.normalizedExistingSessionId ? { processOwner: { kind: 'session' as const, sessionId: params.normalizedExistingSessionId } } : {}),
        ...(params.processEnv.HAPPIER_HOME_DIR ? { happierHomeDir: params.processEnv.HAPPIER_HOME_DIR } : {}),
        processEnv: params.processEnv,
        extraEnv,
        unsetEnvKeys: params.unsetEnvKeys,
      });
      const added = await params.sessionHost.addSession({
        trackingKey,
        argv: params.args,
        env: Object.fromEntries(Object.entries(sessionEnvironment).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
        cwd: params.directory,
        ...(params.sessionHostAccountChangesCheckpoint ? { accountChangesCheckpoint: params.sessionHostAccountChangesCheckpoint } : {}),
        // What this admission already decided, so the host re-derives none of it (no credential).
        launch: {
          ...(params.sessionHostLaunchAccount ? { account: params.sessionHostLaunchAccount } : {}),
          ...(params.sessionHostRequesterSettings ? { requesterSettings: params.sessionHostRequesterSettings } : {}),
          ...(params.runnerAgentSessionBootstrapAuthorization?.bootstrap ? { runnerBootstrap: {
            path: params.runnerAgentSessionBootstrapAuthorization.bootstrapFilePath,
            bootstrap: params.runnerAgentSessionBootstrapAuthorization.bootstrap,
          } } : {}),
        },
      }, params.sessionHostProtectedCurrentness, params.launchSignal, result => {
        lateCancellation = result;
        finishRunnerStart('cancelled', { launchMode });
        params.onInFlightHostLaunchCancellation?.(result);
      });
      try {
        params.releaseHostHold?.();
      } catch {
        params.logDebug('[DAEMON RUN] Session host hold release failed', { trackingKey });
      }
      if (added.status !== 'added') {
        runnerStartStatus = added.status;
        if (added.result.type === 'error') runnerStartErrorCode = readSpawnSessionRefusalCode(added.result.errorDetail);
        needsUnstartedCleanup = true;
        return added.result;
      }
      const hosted = added.session;
      let failureCause: CapturedChildStderr['failureCause'];
      started = {
        pid: hosted.hostPid,
        hosted,
        // Host stderr is shared: retain only this Session's typed end diagnostic.
        readStderr: () => ({ head: '', tail: '', ...(failureCause ? { failureCause } : {}) }),
        flushDiagnostics: () => {},
        onExit: (listener) => { void hosted.ended.then(end => {
          failureCause = end.failureCause;
          listener(end.exitCode, end.signal, end);
        }); },
      };
    } else {
      const launched = await launchDetachedHappierProcess({
        args: params.args,
        directory: params.directory,
        processEnv: params.processEnv,
        extraEnv,
        ...(params.unsetEnvKeys ? { unsetEnvKeys: params.unsetEnvKeys } : {}),
        ...(params.normalizedExistingSessionId ? { sessionId: params.normalizedExistingSessionId } : {}),
        ...(params.runnerLaunchOptions ? { runnerLaunchOptions: params.runnerLaunchOptions } : {}),
        memoryHighBytes: params.memoryHighBytes,
        ...(params.revalidateBeforeCommit ? { revalidateBeforeCommit: params.revalidateBeforeCommit } : {}),
        ...(params.readSpawnFailureLimits ? { readSpawnFailureLimits: params.readSpawnFailureLimits } : {}),
        logDebug: params.logDebug,
        sanitizeDiagnosticText,
        ...(params.createStreamingSanitizer ? { createStreamingSanitizer: params.createStreamingSanitizer } : {}),
      });
      if (launched.status === 'refused') {
        runnerStartStatus = 'refused';
        return launched.result;
      }
      if (launched.status === 'failed') {
        needsUnstartedCleanup = true;
        return launched.result;
      }
      const { child } = launched.launch;
      child.on('error', (error) => {
        const stderrTail = sanitizeChildStderrTail(launched.launch.readStderr().tail, sanitizeDiagnosticText);
        params.logDebug('[DAEMON RUN] Child process error:', {
          error: sanitizeDiagnosticText(error instanceof Error ? error.message : String(error)),
          stderrTail,
        });
      });
      started = {
        pid: launched.launch.pid,
        childProcess: child,
        ...(launched.launch.linuxLaunchUnit ? { linuxLaunchUnit: launched.launch.linuxLaunchUnit } : {}),
        readStderr: launched.launch.readStderr,
        flushDiagnostics: launched.launch.flushDiagnostics,
        onExit: (listener) => { child.on('exit', listener); },
        terminate: () => terminateProcessTree(child, { graceMs: 1_000 }).then(() => undefined),
      };
    }
    runnerStartStatus = 'completed';
  } catch (error) {
    if (params.launchSignal?.aborted && error === params.launchSignal.reason) runnerStartStatus = 'cancelled';
    throw error;
  } finally {
    if (!lateCancellation) finishRunnerStart(runnerStartStatus, {
      launchMode, ...(runnerStartErrorCode === undefined ? {} : { errorCode: runnerStartErrorCode }),
    });
    if (needsUnstartedCleanup) await cleanupUnstartedLaunch(params);
  }
  const finishWebhookWait = startSessionLaunchPhase('runner_wait_for_webhook', correlation);
  const pid = started.pid;
  let observeHostedEnd!: () => void;
  const hostedEndObserved = new Promise<void>((resolve) => { observeHostedEnd = resolve; });
  let resolveAcceptedSpawnMarker!: (accepted: boolean) => void;
  const acceptedSpawnMarkerGate = new Promise<boolean>((resolve) => {
    resolveAcceptedSpawnMarker = resolve;
  });
  const hosted = started.hosted;
  const trackedSession: TrackedSession = {
    trackingKey,
    startedBy: 'daemon',
    happySessionId:
      params.normalizedExistingSessionId || `PID-${pid}`,
    pid,
    ...(started.linuxLaunchUnit ? { linuxLaunchUnit: started.linuxLaunchUnit } : {}),
    ...(started.childProcess ? { childProcess: started.childProcess } : {}),
    ...(hosted ? {
      hostedSession: { end: hosted.end, hasReportedCommandEnd: hosted.hasReportedCommandEnd,
        waitForCommandEnd: hosted.waitForCommandEnd, observesCommandEnd: hosted.observesCommandEnd, observed: hostedEndObserved,
        readReportedExit: () => terminalObservation?.exit, reportHostMissing: hosted.reportHostMissing },
      sessionRunnerStartingMode: readSessionRunnerStartingModeFromProcessCommand(params.args.join(' ')),
    } : {}),
    spawnOptions: params.trackedSpawnOptions,
    ...(params.sessionCreationOutcome
        ? { sessionCreationOutcome: params.sessionCreationOutcome }
        : {}),
    acceptedSpawnMarkerGate,
    ...(params.runnerAgentSessionBootstrapAuthorization ? {
      agentRuntimeDaemonServiceAuthorityFilePath:
        params.runnerAgentSessionBootstrapAuthorization
          .authorityFilePath,
      runnerAgentBootstrapIdentity: {
        agentId:
          params.runnerAgentSessionBootstrapAuthorization.descriptor.agentId,
        backendId:
          params.runnerAgentSessionBootstrapAuthorization.descriptor.backendId,
      },
    } : {}),
    ...(params.runnerAgentInvocationContext ? {
      runnerAgentInvocationContext:
        params.runnerAgentInvocationContext,
    } : {}),
    vendorResumeId: params.effectiveResume || undefined,
    directoryCreated: params.directoryCreated,
    message: params.directoryCreated
      ? `The path '${params.trackedSpawnOptions.directory}' did not exist. We created a new folder and spawned a new session there.`
      : undefined,
  };
  let startupLaunchCancellation: ReturnType<CancelStartupLaunch> | null = null;
  let hostedStartupEndRequest: { outcome: ReturnType<HostedSessionHandle['end']>; signal: AbortSignal } | undefined;
  const cancelStartupLaunch: CancelStartupLaunch = async (intent) => {
    if (started.hosted) {
      const hosted = started.hosted;
      // A crashed host reports no command end. Its observed exit ended this Session too.
      const hasEnded = () => hosted.hasReportedCommandEnd() || terminalObservation !== null;
      if (!hasEnded()) {
        let issuedRequest: typeof hostedStartupEndRequest;
        const request = () => {
          if (!hostedStartupEndRequest) {
            const signal = AbortSignal.timeout(configuration.daemonStopSessionWaitForExitMs);
            hostedStartupEndRequest = { outcome: hosted.end(undefined, signal), signal };
          }
          issuedRequest = hostedStartupEndRequest;
          return issuedRequest.outcome;
        };
        const releaseRequest = () => {
          if (hostedStartupEndRequest === issuedRequest) hostedStartupEndRequest = undefined;
        };
        try {
          const outcome = await (intent === 'requested_stop' ? requestHostedStop(trackedSession, request) : request());
          if (outcome.status !== 'termination_requested') {
            releaseRequest();
            if (!hasEnded()) return { status: 'incomplete', reason: 'process_still_running' };
          } else if (!await hosted.waitForCommandEnd(issuedRequest?.signal)) {
            releaseRequest();
            return { status: 'incomplete',
              reason: hosted.observesCommandEnd() ? 'termination_requested' : 'exit_cleanup_incomplete' };
          }
        } catch (error) {
          releaseRequest();
          throw error;
        }
      }
      // The exact exit observer owns the hosted Session's launch resources.
      await hostedEndObserved;
      return hasEnded() && !isCurrentTrackedSession(params.trackedSessionsByKey, trackedSession)
        ? { status: 'stopped' }
        : { status: 'incomplete', reason: 'exit_cleanup_incomplete' };
    }
    const detached = started;
    startupLaunchCancellation ??= (async () => {
      try {
        await params.cleanupSpawnResources();
      } catch {
        return {
          status: 'incomplete' as const,
          reason: 'exit_cleanup_incomplete' as const,
        };
      }
      if (process.platform === 'win32') {
        if (
          trackedSession.processStartTimeMs === undefined
        ) {
          return {
            status: 'incomplete' as const,
            reason:
              'terminal_host_custody_unproven' as const,
          };
        }
        const windowsDisposition =
          await createExactWindowsProcessCancellation({
            pid: trackedSession.pid,
            processStartTimeMs:
              trackedSession.processStartTimeMs,
            processCommandHash:
              trackedSession.processCommandHash,
          })();
        if (windowsDisposition.status !== 'stopped') {
          return windowsDisposition;
        }
      } else {
        await detached.terminate();
        const child = detached.childProcess;
        // The process census can see a zombie before Node reaps its child.
        // Join that exit before checking whether the owned group is empty.
        if (child.exitCode === null && child.signalCode === null && !isPidPresent(pid)) {
          await once(child, 'exit');
        }
      }
      return await completeStartupCancellationCleanup({
        trackedSession,
        wrapperPid: pid,
        trackedSessionsByKey: params.trackedSessionsByKey,
        onChildExited: params.onChildExited,
      });
    })();
    return startupLaunchCancellation;
  };
  trackedSession.cancelStartupLaunchBeforeAck =
    cancelStartupLaunch;
  let terminalObservation: Readonly<{
    failure: Extract<SpawnSessionResult, { type: 'error' }>;
    exit: ChildExit;
  }> | null = null;
  let spawnRequestSettled = false;
  let markerPublished = false;
  let terminalObservationPromise: Promise<void> | null = null;
  let custodyDenied = false;
  let provisionalAwaiter: ((session: TrackedSession) => void) | undefined;
  let provisionalResolver: ((result: SpawnSessionResult) => void) | undefined;
  let provisionalTimeout: NodeJS.Timeout | undefined;
  const clearExactProvisionalWaiterCustody = (): void => {
    if (params.spawnAwaiterByKey.get(trackingKey) === provisionalAwaiter) {
      params.spawnAwaiterByKey.delete(trackingKey);
    }
    if (params.spawnResultResolverByKey.get(trackingKey) === provisionalResolver) {
      params.spawnResultResolverByKey.delete(trackingKey);
    }
    if (provisionalTimeout) {
      clearTimeout(provisionalTimeout);
    }
    if (params.spawnWebhookTimeoutByKey.get(trackingKey) === provisionalTimeout) {
      params.spawnWebhookTimeoutByKey.delete(trackingKey);
    }
  };
  const settleProvisionalSpawnResult = (result: SpawnSessionResult): void => {
    if (!provisionalResolver) return;
    clearExactProvisionalWaiterCustody();
    provisionalResolver(result);
  };
  const retainsTrackedSessionOwner = (): boolean =>
    isCurrentTrackedSession(params.trackedSessionsByKey, trackedSession);
  const delegateTerminalObservationIfStillOwned = (exit: ChildExit): Promise<void> | null => {
    if (!isCurrentTrackedSession(params.trackedSessionsByKey, trackedSession)) {
      return null;
    }
    const observation = Promise.resolve(params.onChildExited(pid, exit));
    void observation.catch((error) => {
      params.logDebug('[DAEMON RUN] Failed to observe terminal spawned child', error);
    });
    return observation;
  };

  const observeTerminalOnce = (
    failure: Extract<SpawnSessionResult, { type: 'error' }>,
    exit: ChildExit,
  ): void => {
    if (terminalObservation) return;
    terminalObservation = { failure, exit };

    if (isCurrentTrackedSession(params.trackedSessionsByKey, trackedSession)) {
      const observation = delegateTerminalObservationIfStillOwned(exit);
      if (observation) {
        terminalObservationPromise = observation.then(() => {
          // The canonical exit owner may retain unresolved runner custody at
          // the wrapper PID as well as promote it. Neither is a startup failure.
          if (!retainsTrackedSessionOwner()) {
            settleProvisionalSpawnResult(failure);
          }
        });
        return;
      }
    }
    if (!markerPublished && !custodyDenied) return;
    settleProvisionalSpawnResult(failure);
  };

  started.onExit((code, signal, hostedEnd) => {
    if (terminalObservation) return;
    started.flushDiagnostics();
    const capturedStderr = started.readStderr();
    const stderrTail = sanitizeChildStderrTail(capturedStderr.tail, sanitizeDiagnosticText);
    params.logDebug(`[DAEMON RUN] ${started.hosted ? `Hosted Session ${trackingKey} of PID` : 'Child PID'} ${pid} exited with code ${code}, signal ${signal}`, stderrTail ? { stderrTail } : undefined);
    if (pid) {
      const failure = buildChildExitBeforeWebhookFailure({ pid, code, signal, stderrHead: capturedStderr.head,
        stderrTail: trackedSession.agentRuntimeDaemonServiceSessionOpenAttestation ? null : capturedStderr.tail,
        failureCause: capturedStderr.failureCause }, sanitizeDiagnosticText);
      const reason = hostedEnd?.hostLost && code === null && signal === null
        ? 'process-missing'
        : spawnRequestSettled ? 'process-exited' : 'process-exited-before-webhook';
      observeTerminalOnce(failure, {
        reason,
        code,
        signal,
        stderrTail,
        childExit: failure.errorDetail.childExit,
        failureCause: failure.errorDetail.failureCause,
        // A hosted Session's end is that Session's only; the host process lives on.
        ...(started.hosted ? { trackingKey } : {}),
        ...(hostedEnd?.observedProviderSessionId ? { observedProviderSessionId: hostedEnd.observedProviderSessionId } : {}),
      });
    }
    void (terminalObservationPromise ?? Promise.resolve()).catch(() => undefined).then(() => observeHostedEnd());
  });

  trackSession(params.trackedSessionsByKey, trackedSession);
  params.spawnLifecycleCallbacks.onTrackedSessionRegistered?.(trackedSession);
  params.spawnLifecycleCallbacks.consumeSessionAttachCleanupForSession(trackingKey);
  params.spawnLifecycleCallbacks.registerSpawnResourceCleanupForSession(trackingKey);
  params.logDebug(`[DAEMON RUN] Waiting for session webhook for PID ${pid}`);
  const spawnResultPromise = waitForSessionWebhook({
    trackingKey,
    pid,
    spawnAwaiterByKey: params.spawnAwaiterByKey,
    takeoverAdmission: params.takeoverAdmission,
    spawnResultResolverByKey: params.spawnResultResolverByKey,
    spawnWebhookTimeoutByKey: params.spawnWebhookTimeoutByKey,
    trackedSessionsByKey: params.trackedSessionsByKey,
    timeoutErrorMessage: `Session webhook timeout for PID ${pid}`,
    onTimeout: (timedOutTrackedSession) => {
      params.logDebug(`[DAEMON RUN] Session webhook timeout for PID ${pid}`);
      void timedOutTrackedSession;
    },
  });
  provisionalAwaiter = params.spawnAwaiterByKey.get(trackingKey);
  provisionalResolver = params.spawnResultResolverByKey.get(trackingKey);
  provisionalTimeout = params.spawnWebhookTimeoutByKey.get(trackingKey);
  const removeExactProvisionalCustody = (): void => {
    untrackSession(params.trackedSessionsByKey, trackedSession);
    clearExactProvisionalWaiterCustody();
  };
  const acceptedRegistration = params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker(trackedSession).then(() => {
    const acceptedPid = trackedSession.pid;
    if (!isCurrentTrackedSession(params.trackedSessionsByKey, trackedSession)) return;
    params.spawnLifecycleCallbacks.registerConnectedServiceSpawnTarget(acceptedPid, trackedSession.trackingKey);
    trackedSession.acceptedSpawnMarkerGate = undefined;
    resolveAcceptedSpawnMarker(true);
  });
  armSessionWebhookStartupCustody(trackedSession, spawnResultPromise, acceptedRegistration);

  try {
    await acceptedRegistration;
  } catch (error) {
    spawnRequestSettled = true;
    custodyDenied = true;
    resolveAcceptedSpawnMarker(false);
    clearExactProvisionalWaiterCustody();
    if (
      isCurrentTrackedSession(params.trackedSessionsByKey, trackedSession)
    ) {
      const incompleteRetirement =
        await resolveSpawnErrorAfterStartupCancellation(cancelStartupLaunch, trackedSession, params.warn);
      if (incompleteRetirement) {
        throw new Error(incompleteRetirement);
      }
    }
    return resolveRejectedSpawnMarker(trackedSession, spawnResultPromise, error);
  }

  markerPublished = true;
  let ownsTrackedPidAfterMarker =
    isCurrentTrackedSession(params.trackedSessionsByKey, trackedSession);
  // EventEmitter callbacks mutate this after TypeScript's synchronous control-flow pass.
  const pendingTerminalObservation = terminalObservation as typeof terminalObservation | Readonly<{
    failure: Extract<SpawnSessionResult, { type: 'error' }>;
    exit: ChildExit;
  }>;
  if (pendingTerminalObservation) {
    const observation = terminalObservationPromise ?? delegateTerminalObservationIfStillOwned(
      pendingTerminalObservation.exit,
    );
    terminalObservationPromise = observation;
    if (observation) {
      try {
        await observation;
      } catch (error) {
        if (trackedSession.sessionWebhookTimedOutAtMs === undefined) throw error;
        // The exit owner logs its cleanup failure and retains any remaining custody.
        resolveAcceptedSpawnMarker(false);
        trackedSession.acceptedSpawnMarkerGate = undefined;
        spawnRequestSettled = true;
        return spawnResultPromise;
      }
    }
    if (!retainsTrackedSessionOwner()) {
      if (ownsTrackedPidAfterMarker) {
        params.spawnLifecycleCallbacks.consumeSessionAttachCleanupForSession(trackingKey);
      }
      settleProvisionalSpawnResult(pendingTerminalObservation.failure);
      resolveAcceptedSpawnMarker(false);
      trackedSession.acceptedSpawnMarkerGate = undefined;
      spawnRequestSettled = true;
      return trackedSession.sessionWebhookTimedOutAtMs !== undefined
        ? spawnResultPromise
        : pendingTerminalObservation.failure;
    }
    // A hosted Session has one exact end. Retain its evidence for heartbeat
    // cleanup retries even if the first observation leaves resources owned.
    if (!hosted) terminalObservation = null;
    ownsTrackedPidAfterMarker =
      isCurrentTrackedSession(params.trackedSessionsByKey, trackedSession);
  }
  if (!ownsTrackedPidAfterMarker) {
    resolveAcceptedSpawnMarker(false);
    trackedSession.acceptedSpawnMarkerGate = undefined;
    clearExactProvisionalWaiterCustody();
    spawnRequestSettled = true;
    if (trackedSession.sessionWebhookTimedOutAtMs !== undefined) return spawnResultPromise;
    return {
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage: `Spawn custody for PID ${pid} was superseded before marker acceptance completed`,
    };
  }
  // A late admission still owns its marker and exit cleanup. Cancellation stops
  // its caller's webhook wait and asks the same startup Stop owner to retire it.
  if (lateCancellation) spawnResultPromise.settleFailure(lateCancellation);
  const spawnResult = lateCancellation ?? await spawnResultPromise;
  finishWebhookWait(lateCancellation ? 'cancelled' : spawnResult.type === 'success' ? 'completed' : 'failed');
  spawnRequestSettled = true;
  if (
    spawnResult.type === 'error'
    && (
      lateCancellation
      || trackedSession.spawnStartupReadinessFailure
      || typeof trackedSession.sessionWebhookTimedOutAtMs === 'number'
    )
  ) {
    custodyDenied = true;
    const incompleteRetirement =
      await resolveSpawnErrorAfterStartupCancellation(
        cancelStartupLaunch, trackedSession, params.warn, lateCancellation ? 'requested_stop' : undefined,
      );
    if (incompleteRetirement) {
      if (lateCancellation) {
        params.logDebug('[DAEMON RUN] Cancelled hosted launch still requires retirement', { trackingKey, reason: incompleteRetirement });
      }
      return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        errorMessage: incompleteRetirement,
      };
    }
    // Generic SPAWN_FAILED is not terminal custody evidence. Publish this
    // exact proof only after the incumbent cancellation owner verified exit
    // and completed cleanup; a deadline or failed retirement supplies none.
    return projectRetiredStartupLaunchResult({ result: spawnResult,
      readinessFailure: trackedSession.spawnStartupReadinessFailure,
      spawnNonce: params.options.spawnNonce, wrapperPid: pid });
  }
  if (spawnResult.type === 'success') {
    delete trackedSession.cancelStartupLaunchBeforeAck;
    params.logDebug('[DAEMON RUN] Session fully spawned with webhook');
  }
  return spawnResult;
}
