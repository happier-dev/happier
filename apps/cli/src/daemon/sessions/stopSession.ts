import type { SessionStopIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import type { SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionHostStopOptions } from '@/session/transport/rpc/localSessionRpcChannel';

import { logger } from '@/ui/logger';
import { projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sessionStopRequestDiagnostics, type SessionStopRequestDiagnostics } from './stopSessionDiagnostics';
import { configuration } from '@/configuration';
import type { TerminalHostAdapter } from '@happier-dev/agents';
import {
  readTerminalAttachmentInfo as readDefaultTerminalAttachmentInfo,
  readTerminalHostAttachmentInfo,
  readTerminalHostAttachmentState,
  removeTerminalAttachmentInfo as removeDefaultTerminalAttachmentInfo,
  removeTerminalHostAttachmentInfo,
  type BorrowedTerminalHostAttachmentInfo,
  type ExactTerminalHostAttachmentInfo,
  type LegacyTerminalHostAttachmentInfo,
  type TerminalAttachmentInfo,
  type TerminalHostAttachmentReadState,
} from '@/terminal/attachment/terminalAttachmentInfo';
import {
  executeConfirmedDeadTerminalHostAttachmentRetirement,
  executeTerminalHostDisposition,
} from '@/terminal/attachment/terminalHostDisposition';
import { buildLegacyTerminalAttachmentHostHandle } from '@/terminal/attachment/legacyTerminalAttachmentHandle';
import { isHostedTerminalMode, type TerminalMode } from '@/terminal/runtime/terminalConfig';
import { resolveTerminalHostRealizedMode } from '@/terminal/runtime/terminalMetadata';
import { probeTerminalHostForRecovery } from '@/integrations/terminal/host/recoveryLiveness';
import { createProcessTreeTerminator, type ProcessTreeTerminationInput, type ProcessTreeTerminationResult } from '@/processes/terminate/terminateProcessTree';
import type { ProcessCensusDependencies } from '@/processes/census/processCensus';
import type { OwnerRemainderPort, OwnerRemainderResult } from '../processes/endOwnerRemainder';

import { isPidSafeHappySessionProcess } from '../pidSafety';
import { resolveTrackedSessionRunnerIdentity, sameTrackedSessionRunnerIdentity } from './sessionReportCorrelation';
import type { TrackedSession } from '../types';
import type { ChildExit } from './onChildExited';
import { requestHostedStop } from '../spawn/startupLaunchCancellation';
import {
  incompleteStopSession,
  type StopSessionIncompleteReason,
  type StopSessionResult,
} from './stopSessionContract';
import type { StrandedBorrowedAttachment } from './recoverStrandedTerminalControlServiceability';
import type { ExactTerminalControlServiceabilityRetirement, RetainedPlainRunnerRetirement, retireExactTerminalControlServiceability } from './retireTerminalControlServiceability';
import { resolveTrackedSessionTerminalPresentation } from './resolveTrackedSessionTerminalPresentation';
import { isCurrentTrackedSession, type SessionTrackingKey, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';

function mapDispositionFailureReason(
  reason: 'legacy_attachment' | 'attachment_mismatch' | 'missing_topology_proof' | 'disposition_in_progress' | 'destroy_failed' | 'retirement_failed' | 'descriptor_retirement_failed',
): StopSessionIncompleteReason {
  return reason === 'retirement_failed'
    ? 'terminal_control_serviceability_retirement_failed'
    : reason === 'descriptor_retirement_failed'
      ? 'terminal_attachment_descriptor_retirement_failed'
    : reason;
}

function isTrackedChildStillLiveForPid(session: TrackedSession, pid: number): boolean {
  const child = session.childProcess;
  if (!child || child.pid !== pid) return false;
  if (child.exitCode !== null || child.signalCode !== null) return false;
  return true;
}

type StopRunnerIdentity = NonNullable<ReturnType<typeof resolveTrackedSessionRunnerIdentity>>;

type TrackedStopRunner = Readonly<Pick<TrackedSession, 'pid' | 'trackingKey'> & {
  tracked: TrackedSession;
  identity: StopRunnerIdentity;
}>;

export type ExactTrackedRunnerStopWitness = Readonly<{
  tracked: TrackedSession;
  sessionRunnerPid?: number;
  processStartTimeMs?: number;
  processCommandHash?: string;
}>;

export type StopSessionOptions = SessionStopRequestDiagnostics & SessionHostStopOptions & Readonly<{
  /** Captured authenticated metadata authority for this Stop; never transported. */
  metadataContext?: Pick<Parameters<typeof retireExactTerminalControlServiceability>[0],
    'credentials' | 'currentness' | 'resolveAuthorizationHeaders'>;
  /** The bound Home reported physical deletion. Other Stops still consult its Session metadata. */
  deletedFromBoundHome?: true;
  expectedTrackedRunner?: ExactTrackedRunnerStopWitness;
  /** A retiring 0.2 terminal has its own shutdown budget. Its process may only end ordinarily. */
  ordinaryEndOnly?: true;
  beforeSignalExactTrackedRunner?: (
    tracked: TrackedSession,
    continuesAdmittedStop?: boolean,
  ) => void | boolean | Promise<void | boolean>;
  /** Nobody asked for this Stop, so what the Session waits for, such as a usage-limit reset, still continues it. */
  keepsAutomaticRecovery?: true;
  /** `explicit_stop`: the caller says it recorded a person's Stop, not a Stop for a restart or cleanup. */
  stopIntent?: SessionStopIntent;
}>;

function isExactTrackedRunner(
  pid: number,
  tracked: TrackedSession | undefined,
  expected: ExactTrackedRunnerStopWitness | undefined,
): tracked is TrackedSession {
  if (!tracked) return false;
  if (!expected) return true;
  return tracked === expected.tracked
    && tracked.pid === pid
    && tracked.sessionRunnerPid === expected.sessionRunnerPid
    && tracked.processStartTimeMs === expected.processStartTimeMs
    && tracked.processCommandHash === expected.processCommandHash;
}

async function forceKillTrackedRunner(params: Readonly<{
  runner: StopRunnerIdentity;
  expectedSession: TrackedSession;
  normalizedSessionId: string;
  tree: boolean;
  claimSignalAuthority(): Promise<boolean>;
  isSignalAuthorityCurrent(): boolean;
  logPidReuseRefusal: (message: string) => void;
  terminateTargets(input: ProcessTreeTerminationInput): Promise<ProcessTreeTerminationResult>;
}>): Promise<boolean> {
  if (!await params.claimSignalAuthority()) return false;
  const { pid, processStartTimeMs, processCommandHash } = params.runner;
  const safe = await isPidSafeHappySessionProcess({
    pid, expectedProcessCommandHash: processCommandHash, expectedProcessStartTimeMs: processStartTimeMs,
  });
  if (!safe) {
    params.logPidReuseRefusal(
      `[DAEMON RUN] Refusing to SIGKILL PID ${pid} for session ${params.normalizedSessionId} (PID reuse safety)`,
    );
    return false;
  }
  if (!params.isSignalAuthorityCurrent()) return false;

  try {
    if (params.expectedSession.startedBy === 'daemon' && params.expectedSession.childProcess?.pid === pid
      && !isTrackedChildStillLiveForPid(params.expectedSession, pid)) return false;
    // The runner's exit wait proves its death. Without a remainder owner, the
    // terminator still has to verify descendant cleanup.
    const result = await params.terminateTargets({
      targets: [{ pid, ...(processStartTimeMs === undefined ? {} : { start: { startTimeMs: processStartTimeMs } }) }],
      tree: params.tree,
      ...(params.tree ? { graceMs: 1 } : { policy: 'kill', waitForExit: false }),
    });
    if (result.outcomes.some(outcome =>
      outcome.outcome === 'refused' || (outcome.outcome === 'survived' && outcome.pid !== pid)
    )) return false;
    logger.debug(
      `[DAEMON RUN] Forced termination requested for session ${params.normalizedSessionId} (pid=${pid})`,
    );
    return true;
  } catch (error) {
    logger.debug(
      `[DAEMON RUN] Failed to force-terminate session ${params.normalizedSessionId} (pid=${pid}):`,
      error,
    );
    return false;
  }
}

export function createStopSession(params: Readonly<{
  trackedSessionsByKey: TrackedSessionMap;
  onChildExited?: (pid: number, exit: ChildExit) => Promise<void>;
  ownerRemainder?: OwnerRemainderPort;
  /** A handover retained this terminal without a successor yet; the pane closes before reaping detached members. */
  ownerRemainderAfterTerminalDisposal?: Pick<OwnerRemainderPort, 'end'>;
  processCensusDependencies?: ProcessCensusDependencies;
  logPidReuseRefusal?: (message: string) => void;
  logWarning?: (message: string, ...args: unknown[]) => void;
  terminalHostAdapters?: Readonly<Partial<Record<TerminalHostAdapter['kind'], TerminalHostAdapter>>>;
  loadTerminalHostAdapters?: () => Promise<Readonly<Partial<Record<TerminalHostAdapter['kind'], TerminalHostAdapter>>>>;
  readHostAttachmentInfo?: typeof readTerminalHostAttachmentInfo;
  readHostAttachmentState?: typeof readTerminalHostAttachmentState;
  removeHostAttachmentInfo?: typeof removeTerminalHostAttachmentInfo;
  readTerminalAttachmentInfo?: typeof readDefaultTerminalAttachmentInfo;
  removeTerminalAttachmentInfo?: typeof removeDefaultTerminalAttachmentInfo;
  waitForTrackedRunnersExit?: (input: Readonly<{
    sessionId: string;
    runners: readonly TrackedStopRunner[];
  }>) => Promise<boolean>;
  /** Physical liveness only; the exit wait owns lifecycle and inventory settlement. */
  areTrackedRunnersExited?: (input: Readonly<{
    sessionId: string;
    runners: readonly TrackedStopRunner[];
  }>) => Promise<boolean>;
  onExactTerminalAttachmentRetired?: (input: Readonly<{
    happyHomeDir: string;
    sessionId: string;
    attachmentInfo: ExactTerminalHostAttachmentInfo;
  }>) => Promise<void>;
  retireExactTerminalControlServiceability?: (input: Readonly<{
    metadataContext?: StopSessionOptions['metadataContext'];
    happyHomeDir: string;
    sessionId: string;
    attachmentInfo: ExactTerminalHostAttachmentInfo;
    terminalMode: TerminalMode;
    stoppedAt: number;
    lifecycleStateReason?: SessionLifecycleStateReason;
  }>) => Promise<ExactTerminalControlServiceabilityRetirement | void>;
  retireAbsentTerminalControlServiceability?: (input: Readonly<{
    metadataContext?: StopSessionOptions['metadataContext'];
    sessionId: string;
    trackedSession: TrackedSession;
    stoppedAt: number;
    lifecycleStateReason?: SessionLifecycleStateReason;
  }>) => Promise<RetainedPlainRunnerRetirement>;
  recoverStrandedTerminalControlServiceability?: (input: Readonly<{
    metadataContext?: StopSessionOptions['metadataContext'];
    sessionId: string;
    expectedAttachmentId?: string;
    borrowedAttachment?: StrandedBorrowedAttachment;
    stoppedAt: number;
    lifecycleStateReason?: SessionLifecycleStateReason;
  }>) => Promise<StopSessionResult | null>;
  expectedTerminalAttachmentId?: string;
  requireTerminalTopologyProof?: boolean;
  provenTerminalHostKindsByPid?: ReadonlyMap<number, TerminalHostAdapter['kind']>;
  provenTerminalModesByPid?: ReadonlyMap<number, TerminalMode>;
  retireUpstreamAuthorityBeforeProcessStop?: (
    trackingKey: SessionTrackingKey,
  ) => Promise<boolean>;
}>): (
  sessionId: string,
  options?: StopSessionOptions,
) => Promise<StopSessionResult> {
  const { trackedSessionsByKey } = params;
  const terminateTargets = createProcessTreeTerminator({ censusDependencies: params.processCensusDependencies,
    platform: params.processCensusDependencies?.platform });
  const logPidReuseRefusal = params.logPidReuseRefusal ?? ((message: string): void => logger.warn(message));
  const logWarning = params.logWarning ?? ((message: string, ...args: unknown[]): void => logger.warn(message, ...args));

  // Stop a session by sessionId or PID fallback
  return async (
    sessionId: string,
    options?: StopSessionOptions,
  ): Promise<StopSessionResult> => {
    const stopStartedAtMs = Date.now();
    const requestDiagnostics = sessionStopRequestDiagnostics(options);
    logger.infoFile('[DAEMON STOP] Attempting Stop', { event: 'session_stop_attempt', sessionId, ...requestDiagnostics });
    logger.debug(`[DAEMON RUN] Attempting to stop session ${sessionId}`);
    const observeStopPhase = async <T>(phase: string, operation: () => Promise<T>): Promise<T> => {
      const startedAtMs = Date.now();
      logger.infoFile('[DAEMON STOP] Physical Stop phase started', { sessionId, phase, ...requestDiagnostics });
      try {
        return await operation();
      } finally {
        logger.infoFile('[DAEMON STOP] Physical Stop phase settled', {
          sessionId, phase, ...requestDiagnostics, elapsedMs: Date.now() - startedAtMs,
          totalElapsedMs: Date.now() - stopStartedAtMs,
        });
      }
    };

    const normalizedSessionId = String(sessionId ?? '').trim();
    if (!normalizedSessionId) return incompleteStopSession('invalid_session_id');
    const isPidFallback = normalizedSessionId.startsWith('PID-');
    const fallbackPid = isPidFallback ? Number.parseInt(normalizedSessionId.replace('PID-', ''), 10) : NaN;

    const matchesTrackedSession = (session: TrackedSession): boolean => {
      const happySessionId = typeof session.happySessionId === 'string' ? session.happySessionId : '';
      const existingSessionId = session.spawnOptions?.existingSessionId;
      return (
        happySessionId === normalizedSessionId ||
        (typeof existingSessionId === 'string' && existingSessionId.trim() === normalizedSessionId) ||
        (isPidFallback && Number.isFinite(fallbackPid) && session.pid === fallbackPid)
      );
    };
    const trackedBeforeStop = new Set(trackedSessionsByKey.values());
    // Resumed while this Stop ran: what the person stopped is gone, and the Session is its new runner's from now on.
    const wasResumedMeanwhile = (): boolean => [...trackedSessionsByKey.values()]
      .some(session => !trackedBeforeStop.has(session) && matchesTrackedSession(session));
    const pidsToStop: number[] = [];
    const expectedTrackedSessionsByPid = new Map<number, TrackedSession>();
    const expectedRunnerIdentities = new Map<number, StopRunnerIdentity | null>();
    const reportedHostedExits = new Map<TrackedSession, ChildExit>();
    for (const session of trackedSessionsByKey.values()) {
      const pid = session.pid;
      if (
        matchesTrackedSession(session)
        && isExactTrackedRunner(
          pid,
          session,
          options?.expectedTrackedRunner,
        )
      ) {
        pidsToStop.push(pid);
        expectedTrackedSessionsByPid.set(pid, session);
        expectedRunnerIdentities.set(pid, resolveTrackedSessionRunnerIdentity(session));
        if (session.hostedSession?.hasReportedCommandEnd()) {
          const exit = session.hostedSession.readReportedExit();
          if (exit) reportedHostedExits.set(session, exit);
        }
      }
    }
    const isCapturedTrackedRunnerCurrent = (pid: number): boolean => {
      const expected = expectedTrackedSessionsByPid.get(pid);
      return isCurrentTrackedSession(trackedSessionsByKey, expected)
        && isExactTrackedRunner(pid, expected, options?.expectedTrackedRunner)
        // The host handle addresses this launch by tracking key. A Session report
        // can fill in its process identity while Stop waits for the census.
        && ((!options?.expectedTrackedRunner && expected.hostedSession !== undefined)
          || sameTrackedSessionRunnerIdentity(resolveTrackedSessionRunnerIdentity(expected), expectedRunnerIdentities.get(pid) ?? null));
    };
    const currentTrackedForCapturedPid = (pid: number): TrackedSession | undefined => {
      const expected = expectedTrackedSessionsByPid.get(pid);
      return expected ? trackedSessionsByKey.get(expected.trackingKey) : undefined;
    };
    const stoppedByPerson = options?.stoppedByPerson || options?.stopIntent === 'explicit_stop' ? true : undefined;
    const claimSignalAuthority = async (pid: number, continuesAdmittedStop?: boolean): Promise<boolean> => {
      const current = currentTrackedForCapturedPid(pid);
      if (!current || !isCapturedTrackedRunnerCurrent(pid)) return false;
      if (await options?.beforeSignalExactTrackedRunner?.(current, continuesAdmittedStop) === false
        || !isCapturedTrackedRunnerCurrent(pid)) return false;
      // A fresh explicit Stop takes over this runner. An End already reported by a host still belongs to its observer.
      if (stoppedByPerson && !current.hostedSession?.hasReportedCommandEnd()) {
        current.guardStopReceipt?.withdrawStopAdmission();
        if (current.stopRequestedReason === 'daemon_shutting_down') delete current.stopRequestedReason;
      }
      return true;
    };
    // The host's observer settles the exact launch key.
    const hostedSessionForPid = (pid: number) => {
      const expected = expectedTrackedSessionsByPid.get(pid);
      return expected?.hostedSession ? { tracked: expected, hosted: expected.hostedSession } : null;
    };
    const hasSettledHostedEnd = (pid: number): boolean => {
      const captured = hostedSessionForPid(pid);
      if (!captured || isCurrentTrackedSession(trackedSessionsByKey, captured.tracked)) return false;
      return captured.hosted.hasReportedCommandEnd() || captured.hosted.readReportedExit() !== undefined;
    };
    const retryReportedHostedExit = async (pid: number, session: TrackedSession): Promise<void> => {
      // Retry an earlier observation. A failure during this Stop stays visible to the caller.
      const exit = reportedHostedExits.get(session);
      if (!exit || !session.hostedSession || !params.onChildExited) return;
      await session.hostedSession.observed;
      if (!isCapturedTrackedRunnerCurrent(pid)) return;
      session.stopRequestedAtMs ??= Date.now();
      await params.onChildExited(pid, exit);
    };
    const resolvePhysicalRunners = (pids: readonly number[]): TrackedStopRunner[] => pids.flatMap(pid => {
      const tracked = expectedTrackedSessionsByPid.get(pid);
      const runner = expectedRunnerIdentities.get(pid);
      if (!tracked || !runner) return [];
      return [{ tracked, identity: runner, trackingKey: tracked.trackingKey, pid: runner.pid }];
    });
    const waitForStoppedRunnersExit = async (): Promise<boolean> => {
      const hostedPids = pidsToStop.filter(pid => hostedSessionForPid(pid));
      await Promise.all(hostedPids.map(pid => hostedSessionForPid(pid)!.hosted.observed));
      if (hostedPids.some(pid => !hasSettledHostedEnd(pid))) return false;
      const runnerPids = pidsToStop.filter(pid => !hostedPids.includes(pid));
      const runners = resolvePhysicalRunners(runnerPids);
      return runners.length === runnerPids.length && (runnerPids.length === 0 || await params.waitForTrackedRunnersExit!({
        sessionId: normalizedSessionId, runners,
      }));
    };
    const haveTrackedRunnersExited = async (trackingPids: readonly number[]): Promise<boolean> => {
      const runnerPids = trackingPids.filter(pid => {
        const hosted = hostedSessionForPid(pid);
        return !hosted;
      });
      if (trackingPids.some(pid => {
        const hosted = hostedSessionForPid(pid);
        return hosted !== null && !hasSettledHostedEnd(pid);
      })) return false;
      if (runnerPids.length === 0) return true;
      if (!params.areTrackedRunnersExited) return false;
      const runners = resolvePhysicalRunners(runnerPids);
      if (runners.length !== runnerPids.length) return false;
      try {
        return await params.areTrackedRunnersExited({ sessionId: normalizedSessionId, runners });
      } catch (error) {
        logWarning(`[DAEMON RUN] Failed to check tracked runner exit for session ${normalizedSessionId}`, error);
        return false;
      }
    };

    // Before readiness the launch owner retains exact process/host custody. Its
    // cancellation also observes exit; terminal metadata need not exist yet.
    const startupLaunches = params.expectedTerminalAttachmentId ? [] : [...expectedTrackedSessionsByPid].flatMap(([pid, session]) => {
      const cancel = session.cancelStartupLaunchBeforeAck;
      return session.startedBy === 'daemon' && cancel ? [{ pid, session, cancel }] : [];
    });
    if (startupLaunches.length > 0 && startupLaunches.length === pidsToStop.length) {
      let endPending = false;
      for (const { pid, session, cancel } of startupLaunches) {
        if (hasSettledHostedEnd(pid)) continue;
        if (!await claimSignalAuthority(pid)) {
          if (hasSettledHostedEnd(pid)) continue;
          return incompleteStopSession('runner_signal_incomplete');
        }
        if (!session.hostedSession) session.stopRequestedAtMs ??= Date.now();
        try {
          const cancellation = await observeStopPhase('startup_launch_cancellation', async () => {
            if (reportedHostedExits.has(session)) await retryReportedHostedExit(pid, session);
            return await cancel('requested_stop');
          });
          if (cancellation.status !== 'stopped' && !hasSettledHostedEnd(pid)) {
            if (cancellation.reason === 'termination_requested') {
              endPending = true;
              continue;
            }
            logWarning('[DAEMON RUN] Startup Stop incomplete', { sessionId: normalizedSessionId, reason: cancellation.reason });
            return incompleteStopSession('runner_signal_incomplete');
          }
        } catch (error) {
          logWarning('[DAEMON RUN] Startup Stop failed', error);
          return incompleteStopSession('runner_signal_incomplete', undefined, {
            failureCause: projectActionFailureCauseV1(error, 'stop.startup_launch_cancellation'),
          });
        }
      }
      return endPending ? { status: 'requested' } : await retireAbsentRunnerServiceability();
    }

    const readHostAttachmentInfo = params.readHostAttachmentInfo ?? readTerminalHostAttachmentInfo;
    const readHostAttachmentState = params.readHostAttachmentState
      ?? (params.readHostAttachmentInfo
        ? async (input: Parameters<typeof readTerminalHostAttachmentInfo>[0]): Promise<TerminalHostAttachmentReadState> => {
            const info = await params.readHostAttachmentInfo!(input);
            return info ? { status: 'present', info } : { status: 'absent' };
          }
        : readTerminalHostAttachmentState);
    let attachmentState: TerminalHostAttachmentReadState = { status: 'absent' };
    try {
      if (!isPidFallback) attachmentState = await readHostAttachmentState({
          happyHomeDir: configuration.happyHomeDir,
          sessionId: normalizedSessionId,
        });
    } catch (error) {
      logWarning(`[DAEMON RUN] Could not read terminal topology for session ${normalizedSessionId}`, error);
      return incompleteStopSession('missing_topology_proof', undefined, {
        failureCause: projectActionFailureCauseV1(error, 'stop.attachment_read'),
      });
    }
    if (attachmentState.status === 'unreadable') {
      logWarning(`[DAEMON RUN] Refusing to stop session ${normalizedSessionId} without readable terminal topology evidence`);
      return incompleteStopSession('missing_topology_proof');
    }
    const attachmentInfo = attachmentState.status === 'present' ? attachmentState.info : null;
    const predecessorAttachmentInfo = !isPidFallback && !attachmentInfo
      ? await (params.readTerminalAttachmentInfo ?? readDefaultTerminalAttachmentInfo)({
          happyHomeDir: configuration.happyHomeDir,
          sessionId: normalizedSessionId,
        }).catch((error: unknown) => {
          logWarning(`[DAEMON RUN] Could not read terminal attachment metadata for session ${normalizedSessionId}`, error);
          return null;
        })
      : null;
    const predecessorAttachmentHandle = predecessorAttachmentInfo
      ? buildLegacyTerminalAttachmentHostHandle(
          predecessorAttachmentInfo,
          configuration.happyHomeDir,
        )
      : null;
    const predecessorWindowsPid = predecessorAttachmentInfo?.terminal.mode === 'windows_terminal'
      || predecessorAttachmentInfo?.terminal.mode === 'windows_console'
      ? predecessorAttachmentInfo.terminal.windows?.pid
      : undefined;
    const hasExactPredecessorWindowsRunner = typeof predecessorWindowsPid === 'number'
      && Number.isSafeInteger(predecessorWindowsPid)
      && predecessorWindowsPid > 0
      && pidsToStop.includes(predecessorWindowsPid);
    if (
      params.expectedTerminalAttachmentId
      && (
        (attachmentInfo?.version !== 2 && attachmentInfo?.version !== 3)
        || attachmentInfo.attachmentId !== params.expectedTerminalAttachmentId
      )
    ) {
      logWarning(`[DAEMON RUN] Refusing to stop replacement terminal host for session ${normalizedSessionId}`);
      return incompleteStopSession('attachment_mismatch');
    }
    const terminalModes: Array<TerminalMode | undefined> = pidsToStop.map((pid) => {
      const provenTerminalHostKind = params.provenTerminalHostKindsByPid?.get(pid);
      if (provenTerminalHostKind) return provenTerminalHostKind;
      const session = currentTrackedForCapturedPid(pid);
      if (!session) return undefined;
      if (typeof session.tmuxSessionId === 'string') return 'tmux';
      return session.spawnOptions?.terminal?.mode;
    });
    const exactAttachment = attachmentInfo && attachmentInfo.version !== 1 ? attachmentInfo : null;
    const actualTerminalModes = exactAttachment ? new Set(pidsToStop.map(pid => {
      const tracked = currentTrackedForCapturedPid(pid);
      const provenMode = params.provenTerminalModesByPid?.get(pid);
      return resolveTerminalHostRealizedMode({
        hostKind: exactAttachment.handle.kind,
        attachmentId: exactAttachment.attachmentId,
        terminal: provenMode ? { mode: provenMode } : tracked?.happySessionMetadataFromLocalWebhook?.terminal,
        launchedTerminal: tracked?.hostedTerminal,
      });
    }).filter(mode => mode !== null)) : null;
    const retiredTerminalMode = actualTerminalModes?.size === 1 ? actualTerminalModes.values().next().value ?? null : null;
    if (!isPidFallback) {
      if (params.requireTerminalTopologyProof && terminalModes.some((mode) => mode === undefined)) {
        logWarning(`[DAEMON RUN] Refusing to stop marker-derived session ${normalizedSessionId} without explicit terminal topology provenance`);
        return incompleteStopSession('missing_topology_proof');
      }
      const matchedTerminalHost = terminalModes.some(isHostedTerminalMode);
      if (
        !attachmentInfo
        && matchedTerminalHost
        && !predecessorAttachmentHandle
        && !hasExactPredecessorWindowsRunner
      ) {
        for (const [index, mode] of terminalModes.entries()) {
          if (!isHostedTerminalMode(mode)) continue;
          const pid = pidsToStop[index]!;
          const expected = expectedTrackedSessionsByPid.get(pid);
          // No unknown host is signalled or disposed. A positively dead runner
          // still proceeds through final presence, remainder and metadata retirement.
          if (await haveTrackedRunnersExited([pid]) && isCapturedTrackedRunnerCurrent(pid)) continue;
          const runner = expectedRunnerIdentities.get(pid);
          const ownsCurrentRunner = expected?.startedBy === 'daemon' && runner
            && isCapturedTrackedRunnerCurrent(pid)
            && await isPidSafeHappySessionProcess({
              pid: runner.pid,
              expectedProcessCommandHash: runner.processCommandHash,
              expectedProcessStartTimeMs: runner.processStartTimeMs,
            });
          // Only a proven daemon-owned headless runner can outlive its optional client.
          const presentation = ownsCurrentRunner && expected
            ? await resolveTrackedSessionTerminalPresentation(expected,
                mode === 'windows_terminal' ? 'windows_console' : mode)
            : null;
          if (ownsCurrentRunner && expected && isCapturedTrackedRunnerCurrent(pid)
            && presentation?.kind === 'provider_attach') continue;
          logWarning(`[DAEMON RUN] Refusing to destroy terminal host without committed attachment identity for session ${normalizedSessionId}`);
          return incompleteStopSession('missing_attachment_identity');
        }
      }
      if (attachmentInfo?.version === 2 && attachmentInfo.handle.kind === 'pty' && !retiredTerminalMode) {
        logWarning(`[DAEMON RUN] Refusing to retire Windows terminal topology without a unique actual-mode proof for session ${normalizedSessionId}`);
        return incompleteStopSession('missing_topology_proof');
      }
    }

    const legacyRecoveryEvidence = attachmentInfo?.version === 1
      ? {
          source: 'host_descriptor' as const,
          attachmentInfo,
          handle: attachmentInfo.handle,
        }
      : predecessorAttachmentInfo
        ? {
            source: 'predecessor_metadata' as const,
            attachmentInfo: predecessorAttachmentInfo,
            handle: predecessorAttachmentHandle,
          }
        : null;
    let terminalHostAdaptersPromise: Promise<Readonly<Partial<Record<TerminalHostAdapter['kind'], TerminalHostAdapter>>> | null> | null = null;
    let terminalHostAdapterFailureCause: ActionFailureCauseV1 | undefined;
    const loadTerminalHostAdapters = async () => {
      if (params.terminalHostAdapters) return params.terminalHostAdapters;
      terminalHostAdaptersPromise ??= params.loadTerminalHostAdapters?.().catch((error) => {
        logWarning(`[DAEMON RUN] Failed to acquire terminal host cleanup adapters for session ${normalizedSessionId}`, error);
        terminalHostAdapterFailureCause = projectActionFailureCauseV1(error, 'stop.terminal_host_adapter_acquisition');
        return null;
      }) ?? Promise.resolve(null);
      return await terminalHostAdaptersPromise;
    };
    async function retireAbsentRunnerServiceability(): Promise<StopSessionResult> {
      const retirementFailure = (error?: unknown) => incompleteStopSession('terminal_control_serviceability_retirement_failed', undefined, {
        failureCause: projectActionFailureCauseV1(error, 'stop.plain_control_serviceability_retirement'),
        effectAttempted: true,
      });
      if (!isPidFallback && params.retireAbsentTerminalControlServiceability && !wasResumedMeanwhile()) {
        try {
          let retired = false;
          for (const trackedSession of expectedTrackedSessionsByPid.values()) {
            const retirement = await observeStopPhase('plain_control_serviceability_retirement', () =>
              params.retireAbsentTerminalControlServiceability!({ sessionId: normalizedSessionId, trackedSession,
                stoppedAt: Date.now(),
                ...(options?.lifecycleStateReason ? { lifecycleStateReason: options.lifecycleStateReason } : {}),
                ...(options?.metadataContext ? { metadataContext: options.metadataContext } : {}) }));
            if (retirement === 'deferred' && [...trackedSessionsByKey.values()].includes(trackedSession)) {
              return retirementFailure();
            }
            if (retirement === 'retired' || retirement === 'deferred') {
              retired = true;
              break;
            }
          }
          if (!retired) {
            // A native runner may publish hostPid before its webhook binds it
            // to the tracked launcher. Reuse recovery's current-Machine and
            // dead-host proof before retiring that different metadata owner.
            const recovered = await params.recoverStrandedTerminalControlServiceability?.({
              sessionId: normalizedSessionId,
              stoppedAt: Date.now(),
              ...(options?.lifecycleStateReason ? { lifecycleStateReason: options.lifecycleStateReason } : {}),
              ...(options?.metadataContext ? { metadataContext: options.metadataContext } : {}),
            });
            return recovered ?? retirementFailure();
          }
        } catch (error) {
          logWarning('[DAEMON RUN] Failed to publish absent terminal control serviceability after runner Stop', error);
          return retirementFailure(error);
        }
      }
      return { status: 'stopped' };
    }
    const retireLegacyAttachmentAfterPositiveDeath = async (
      evidence: NonNullable<typeof legacyRecoveryEvidence>,
      options: Readonly<{ runnerExitProven: boolean; exitedRunnerPids: readonly number[] }>,
    ): Promise<StopSessionResult> => {
      if (evidence.handle) {
        const adapters = await loadTerminalHostAdapters();
        const adapter = adapters?.[evidence.handle.kind];
        if (!adapter) return incompleteStopSession('terminal_host_adapter_unavailable', undefined,
          terminalHostAdapterFailureCause ? { failureCause: terminalHostAdapterFailureCause } : undefined);
        const probe = await probeTerminalHostForRecovery({ adapter, handle: evidence.handle });
        if (probe.status === 'alive') return incompleteStopSession('legacy_attachment');
        if (probe.status === 'inconclusive') return incompleteStopSession('missing_topology_proof');
      } else {
        const persistedWindowsPid = evidence.source === 'predecessor_metadata'
          && (
            evidence.attachmentInfo.terminal.mode === 'windows_terminal'
            || evidence.attachmentInfo.terminal.mode === 'windows_console'
          )
          ? evidence.attachmentInfo.terminal.windows?.pid
          : undefined;
        const exactWindowsRunnerExited = options.runnerExitProven
          && typeof persistedWindowsPid === 'number'
          && Number.isSafeInteger(persistedWindowsPid)
          && persistedWindowsPid > 0
          && options.exitedRunnerPids.includes(persistedWindowsPid);
        if (
          !exactWindowsRunnerExited
          && (
            evidence.source !== 'predecessor_metadata'
            || evidence.attachmentInfo.terminal.mode !== 'plain'
            || !options.runnerExitProven
          )
        ) {
          return incompleteStopSession('legacy_attachment');
        }
      }

      if (evidence.source === 'host_descriptor') {
        const disposition = await executeConfirmedDeadTerminalHostAttachmentRetirement({
          happyHomeDir: configuration.happyHomeDir,
          sessionId: normalizedSessionId,
          expectedAttachmentInfo: evidence.attachmentInfo,
          readAttachmentInfo: readHostAttachmentInfo,
          removeAttachmentInfo: params.removeHostAttachmentInfo ?? removeTerminalHostAttachmentInfo,
        });
        return disposition.status === 'retired'
          ? pidsToStop.length > 0 ? await retireAbsentRunnerServiceability() : { status: 'stopped' }
          : disposition.status === 'parked'
            ? incompleteStopSession(mapDispositionFailureReason(disposition.reason), undefined, { failureCause: disposition.failureCause })
            : incompleteStopSession('terminal_attachment_descriptor_retirement_failed', undefined, { failureCause: disposition.failureCause });
      }

      const removed = await (
        params.removeTerminalAttachmentInfo ?? removeDefaultTerminalAttachmentInfo
      )({
        happyHomeDir: configuration.happyHomeDir,
        sessionId: normalizedSessionId,
        expected: evidence.attachmentInfo,
      }).catch((error: unknown) => {
        logWarning(`[DAEMON RUN] Could not remove terminal attachment metadata for session ${normalizedSessionId}`, error);
        return false;
      });
      return removed
        ? pidsToStop.length > 0 ? await retireAbsentRunnerServiceability() : { status: 'stopped' }
        : incompleteStopSession('attachment_mismatch');
    };

    const releaseBorrowedAttachment = async (
      attachmentInfo: BorrowedTerminalHostAttachmentInfo,
      retireStrandedAttachment?: () => Promise<ExactTerminalControlServiceabilityRetirement>,
    ): Promise<StopSessionResult> => {
      const retirementStartedAtMs = Date.now();
      let superseded = false;
      // Withdrawal and a downgrade to Restricted can dispose of the local attachment without an Account write.
      // The exact runner or the installed computer already reports the process end.
      const canPublishServiceability = options?.lifecycleStateReason !== 'machine_access_withdrawn'
        && options?.endOpenRuns !== true;
      const disposition = await executeTerminalHostDisposition({
        happyHomeDir: configuration.happyHomeDir,
        sessionId: normalizedSessionId,
        expectedAttachmentId: attachmentInfo.attachmentId,
        expectedAttachmentInfo: attachmentInfo,
        intent: { kind: 'release_borrowed_host', reason: 'explicit_user_stop' },
        readAttachmentState: readHostAttachmentState,
        removeAttachmentInfo: params.removeHostAttachmentInfo ?? removeTerminalHostAttachmentInfo,
        beforeDescriptorRetirement: canPublishServiceability
          && (retireStrandedAttachment || (params.retireExactTerminalControlServiceability && retiredTerminalMode))
          ? async ({ attachmentInfo: currentAttachmentInfo }) => {
              const serviceabilityStartedAtMs = Date.now();
              if (retireStrandedAttachment) {
                if (await retireStrandedAttachment() === 'superseded') {
                  superseded = true;
                  throw new Error('terminal_control_serviceability_retirement_superseded');
                }
              } else if (params.retireExactTerminalControlServiceability && retiredTerminalMode) {
                await params.retireExactTerminalControlServiceability({
                  ...(options?.metadataContext ? { metadataContext: options.metadataContext } : {}),
                  happyHomeDir: configuration.happyHomeDir,
                  sessionId: normalizedSessionId,
                  attachmentInfo: currentAttachmentInfo,
                  terminalMode: retiredTerminalMode,
                  stoppedAt: Date.now(),
                  ...(options?.lifecycleStateReason ? { lifecycleStateReason: options.lifecycleStateReason } : {}),
                });
              }
              logger.infoFile('[DAEMON STOP] Borrowed control serviceability retirement completed', {
                sessionId: normalizedSessionId,
                elapsedMs: Date.now() - serviceabilityStartedAtMs,
              });
            }
          : undefined,
      });
      if (disposition.status !== 'retired') {
        if (superseded) return incompleteStopSession('attachment_mismatch');
        return disposition.status === 'parked'
          ? incompleteStopSession(mapDispositionFailureReason(disposition.reason), undefined, { failureCause: disposition.failureCause })
          : incompleteStopSession('terminal_attachment_descriptor_retirement_failed', undefined, { failureCause: disposition.failureCause });
      }
      await params.onExactTerminalAttachmentRetired?.({
        happyHomeDir: configuration.happyHomeDir,
        sessionId: normalizedSessionId,
        attachmentInfo,
      }).catch((error) => {
        logWarning(`[DAEMON RUN] Failed to record terminal host retirement for session ${normalizedSessionId}`, error);
      });
      logger.infoFile('[DAEMON STOP] Borrowed attachment retirement completed', {
        sessionId: normalizedSessionId,
        elapsedMs: Date.now() - retirementStartedAtMs,
        totalElapsedMs: Date.now() - stopStartedAtMs,
      });
      return { status: 'stopped' };
    };

    if (pidsToStop.length === 0) {
      if (attachmentInfo?.version === 3 && options?.expectedTrackedRunner) {
        return incompleteStopSession('tracked_runner_absent');
      }
      const legacyRetirement = legacyRecoveryEvidence
        ? await retireLegacyAttachmentAfterPositiveDeath(legacyRecoveryEvidence, {
          runnerExitProven: false,
          exitedRunnerPids: [],
        })
        : null;
      // A living Herdr pane may be the person's own, already released: recovery knows who opened it.
      const livingHerdrPane = predecessorAttachmentInfo?.terminal.mode === 'herdr'
        && legacyRetirement?.status === 'incomplete' && legacyRetirement.reason === 'legacy_attachment';
      if (legacyRetirement && !livingHerdrPane) return legacyRetirement;
      // A physically deleted row cannot supply recovery metadata. Still retire any
      // locally known topology and, above, fence and stop any tracked runner.
      const needsStrandedRecovery = !options?.deletedFromBoundHome || attachmentInfo || predecessorAttachmentInfo;
      if (!isPidFallback && needsStrandedRecovery && params.recoverStrandedTerminalControlServiceability) {
        try {
          const recovered = await params.recoverStrandedTerminalControlServiceability({
            sessionId: normalizedSessionId,
            stoppedAt: Date.now(),
            ...(options?.lifecycleStateReason ? { lifecycleStateReason: options.lifecycleStateReason } : {}),
            ...(options?.metadataContext ? { metadataContext: options.metadataContext } : {}),
            ...(attachmentInfo?.version === 2 ? { expectedAttachmentId: attachmentInfo.attachmentId } : {}),
            ...(attachmentInfo?.version === 3 ? { borrowedAttachment: {
              info: attachmentInfo,
              release: (retire: () => Promise<ExactTerminalControlServiceabilityRetirement>) =>
                releaseBorrowedAttachment(attachmentInfo, retire),
            } } : {}),
          });
          if (recovered) {
            if (recovered.status !== 'stopped' || attachmentInfo?.version !== 2) return recovered;
            const adapter = (await loadTerminalHostAdapters())?.[attachmentInfo.handle.kind];
            const disposition = await executeTerminalHostDisposition({
              happyHomeDir: configuration.happyHomeDir,
              sessionId: normalizedSessionId,
              expectedAttachmentId: attachmentInfo.attachmentId,
              intent: { kind: 'retire_confirmed_dead_attachment', reason: 'positive_dead_recovery' },
              ...(adapter ? { adapter } : {}),
              readAttachmentInfo: readHostAttachmentInfo,
              removeAttachmentInfo: params.removeHostAttachmentInfo ?? removeTerminalHostAttachmentInfo,
            });
            if (disposition.status !== 'retired') {
              return incompleteStopSession('terminal_attachment_descriptor_retirement_failed', undefined, { failureCause: disposition.failureCause });
            }
            await params.onExactTerminalAttachmentRetired?.({
              happyHomeDir: configuration.happyHomeDir,
              sessionId: normalizedSessionId,
              attachmentInfo,
            }).catch((error) => {
              logWarning(`[DAEMON RUN] Failed to record terminal host retirement for session ${normalizedSessionId}`, error);
            });
            return recovered;
          }
        } catch (error) {
          logWarning(`[DAEMON RUN] Failed to inspect stranded terminal control for session ${normalizedSessionId}`, error);
          return incompleteStopSession('missing_topology_proof', undefined, {
            failureCause: projectActionFailureCauseV1(error, 'stop.stranded_control_recovery'),
          });
        }
      }
      if (attachmentInfo?.version === 2 || attachmentInfo?.version === 3) {
        logWarning(`[DAEMON RUN] Refusing to destroy terminal host without exact tracked-runner exit proof for session ${normalizedSessionId}`);
        return incompleteStopSession('tracked_runner_absent');
      }
      if (legacyRetirement) return legacyRetirement;
      logger.debug(`[DAEMON RUN] Session ${normalizedSessionId} not found`);
      return { status: 'not_found' };
    }

    let terminalHostAdapterForDisposition: TerminalHostAdapter | null = null;
    if (attachmentInfo?.version === 2) {
      const adapters = await loadTerminalHostAdapters();
      terminalHostAdapterForDisposition = adapters?.[attachmentInfo.handle.kind] ?? null;
      if (!terminalHostAdapterForDisposition) {
        return incompleteStopSession('terminal_host_adapter_unavailable', undefined,
          terminalHostAdapterFailureCause ? { failureCause: terminalHostAdapterFailureCause } : undefined);
      }
    }

    const runnersAlreadyExited = await observeStopPhase('runner_exit_probe', () => haveTrackedRunnersExited(pidsToStop));
    const remainderOwner = { kind: 'session', sessionId: normalizedSessionId } as const;
    const capturedRemainder = params.ownerRemainder && pidsToStop.length > 0
      ? await observeStopPhase('remainder_capture', () => params.ownerRemainder!.capture(remainderOwner))
      : undefined;
    if (capturedRemainder) {
      // A planned retirement already captured this generation's physical tree.
      // A later logical Session census must not erase its reparented Run children.
      for (const session of expectedTrackedSessionsByPid.values()) session.ownerRemainderCapture ??= capturedRemainder;
    }
    let captureFailure = capturedRemainder?.processFailure;
    let stoppedAny = false;
    let signalFailureCause: ActionFailureCauseV1 | undefined;
    const signaledPids: number[] = [];
    const hostedStopSignals = new Map<number, AbortSignal>();
    const confirmedExitedPids: number[] = runnersAlreadyExited ? [...pidsToStop] : [];
    for (const pid of runnersAlreadyExited ? [] : pidsToStop) {
      const session = currentTrackedForCapturedPid(pid);
      if (!session || !isCapturedTrackedRunnerCurrent(pid)) continue;
      const isSignalAuthorityCurrent = (): boolean => isCapturedTrackedRunnerCurrent(pid);
      try {
        if (!await observeStopPhase('signal_authority', () => claimSignalAuthority(pid))) continue;
        const { lifecycleStateReason, endOpenRuns, hostStopping } = options ?? {};
        const stop: SessionHostStopOptions = {
          ...(lifecycleStateReason ? { lifecycleStateReason } : {}),
          ...(stoppedByPerson ? { stoppedByPerson } : {}),
          ...(endOpenRuns ? { endOpenRuns } : {}),
          ...(hostStopping ? { hostStopping } : {}),
        };
        const reason = hostStopping && !stoppedByPerson ? 'daemon_shutting_down' : undefined;
        const hosted = session.hostedSession;
        if (hosted) {
          // The session host ends this Session; a signal to its pid would end every hosted Session.
          if (hosted.hasReportedCommandEnd()) {
            if (reportedHostedExits.has(session)) await retryReportedHostedExit(pid, session);
            confirmedExitedPids.push(pid);
            continue;
          }
          const signal = AbortSignal.timeout(configuration.daemonStopSessionWaitForExitMs);
          const end = await observeStopPhase('signal_request', () =>
            requestHostedStop(session, () => hosted.end(stop, signal), reason));
          if (end.status !== 'termination_requested') {
            if ((end.status === 'host_unavailable' || end.status === 'not_hosted')
              && await hosted.waitForCommandEnd(signal)) {
              await hosted.observed;
            }
            if (hosted.hasReportedCommandEnd() || hasSettledHostedEnd(pid)) confirmedExitedPids.push(pid);
            continue;
          }
          stoppedAny = true;
          signaledPids.push(pid);
          hostedStopSignals.set(pid, signal);
          continue;
        }
        if (params.retireUpstreamAuthorityBeforeProcessStop
          && !await observeStopPhase('upstream_authority_retirement', () =>
            params.retireUpstreamAuthorityBeforeProcessStop!(session.trackingKey))
        ) {
          logWarning(
            `[DAEMON RUN] Refusing to signal session ${normalizedSessionId} because upstream authority retirement was incomplete`,
          );
          return incompleteStopSession('runner_signal_incomplete');
        }
        if (!isSignalAuthorityCurrent()) continue;
        const runner = expectedRunnerIdentities.get(pid);
        if (!runner) continue;
        const safe = await observeStopPhase('runner_identity', () => isPidSafeHappySessionProcess({
          pid: runner.pid, expectedProcessCommandHash: runner.processCommandHash,
          expectedProcessStartTimeMs: runner.processStartTimeMs,
        }));
        if (!safe) {
          logPidReuseRefusal(`[DAEMON RUN] Refusing to signal PID ${runner.pid} for session ${normalizedSessionId} (PID reuse safety)`);
          continue;
        }
        if (!isSignalAuthorityCurrent()
          || (session.startedBy === 'daemon' && session.childProcess?.pid === runner.pid
            && !isTrackedChildStillLiveForPid(session, runner.pid))) continue;
        if (params.ownerRemainder && session.ownerRemainderCapture?.scope !== 'subtree') {
          // Logical ownership can belong to a child Run or a shared launch fence.
          // Retain this runner's exact native tree before its ancestry disappears.
          const tree = await observeStopPhase('runner_tree_capture', () => params.ownerRemainder!.captureTree(remainderOwner, {
            pid: runner.pid,
            ...(runner.processStartTimeMs === undefined ? {} : { start: { startTimeMs: runner.processStartTimeMs } }),
          }));
          if (!isSignalAuthorityCurrent()) continue;
          // Capture is observation, not signal authority. The exact runner's
          // existing custody/identity checks still own its graceful Stop.
          // Retain capture failure for cleanup rather than stranding a live runner.
          if (!tree) return incompleteStopSession('process_owner_observation_unavailable');
          captureFailure ??= tree.processFailure;
          // Keep the logical witness already captured before ancestry vanished.
          session.ownerRemainderCapture = tree.processFailure && capturedRemainder
            ? { ...capturedRemainder, processFailure: tree.processFailure } : tree;
          delete session.ownerRemainderResult;
        }
        if (lifecycleStateReason || stoppedByPerson || endOpenRuns || hostStopping) {
          // A signal carries no words, and a guest's own runner is the only process that can write them under the
          // Session key. A runner that never answers is stopped after the wait Stop already grants a runner.
          const { handOverLocalSessionStopReason } = await import('@/session/transport/rpc/localSessionRpcChannel');
          const { lifecycleStateReason: reason, ...intent } = stop;
          const taken = await observeStopPhase('reason_handover', () => handOverLocalSessionStopReason({
            sessionId: session.happySessionId ?? normalizedSessionId, expectedHostPid: runner.pid,
            ...(reason ? { reason } : {}), ...intent,
            signal: AbortSignal.timeout(configuration.daemonStopSessionWaitForExitMs),
          }));
          if (!taken) logger.debug(`[DAEMON RUN] Session ${normalizedSessionId} runner did not take its stop reason`);
          if (!isSignalAuthorityCurrent()) continue;
        }
        const recordHostStop = reason && session.stopRequestedAtMs === undefined && session.stopRequestedReason === undefined;
        session.stopRequestedAtMs ??= Date.now();
        if (recordHostStop) session.stopRequestedReason = reason;
        // The runner lifecycle owns its established exit wait; one terminator owns every signal.
        const result = await observeStopPhase('signal_request', () => terminateTargets({
          targets: [{ pid: runner.pid, ...(runner.processStartTimeMs === undefined ? {} : { start: { startTimeMs: runner.processStartTimeMs } }) }],
          tree: false, waitForExit: false,
        }));
        if (result.outcomes.some(outcome => outcome.outcome === 'refused')) {
          if (recordHostStop && session.stopRequestedReason === reason) delete session.stopRequestedReason;
          continue;
        }
        stoppedAny = true;
        signaledPids.push(pid);
      } catch (error) {
        logger.debug(`[DAEMON RUN] Failed to signal session ${normalizedSessionId} (pid=${pid}):`, error);
        signalFailureCause ??= projectActionFailureCauseV1(error, 'stop.runner_signal');
      }
    }

    const unsignaledPids = pidsToStop.filter((pid) =>
      !signaledPids.includes(pid) && !confirmedExitedPids.includes(pid));
    if (
      unsignaledPids.length > 0
      && await haveTrackedRunnersExited(unsignaledPids)
    ) {
      confirmedExitedPids.push(...unsignaledPids);
    }

    if (stoppedAny) {
      logger.debug(`[DAEMON RUN] Stop requested for session ${normalizedSessionId}; waiting for exit observation`);
    }
    const runnersWithStopDisposition = new Set([...signaledPids, ...confirmedExitedPids]);
    if (runnersWithStopDisposition.size !== pidsToStop.length) {
      logWarning(`[DAEMON RUN] Stop signaling was incomplete for session ${normalizedSessionId}`);
      return incompleteStopSession(captureFailure
        ? 'process_owner_observation_unavailable' : 'runner_signal_incomplete', captureFailure,
        signalFailureCause ? { failureCause: signalFailureCause } : undefined);
    }
    if (!params.waitForTrackedRunnersExit) {
      logWarning(`[DAEMON RUN] Stop cannot prove runner exit for session ${normalizedSessionId}`);
      return incompleteStopSession('runner_exit_observer_unavailable');
    }
    // A dead runner still owns exit settlement and inventory custody. Record
    // explicit Stop before the lifecycle observes it, including runners that
    // needed no signal, so their exit cannot become automatic crash recovery.
    for (const pid of confirmedExitedPids) {
      if (isCapturedTrackedRunnerCurrent(pid)) {
        expectedTrackedSessionsByPid.get(pid)!.stopRequestedAtMs ??= Date.now();
      }
    }
    for (const [pid, signal] of hostedStopSignals) {
      const hosted = hostedSessionForPid(pid)?.hosted;
      if (hosted && !await hosted.waitForCommandEnd(signal)) {
        // The live host has the request: its Session is ending, and the exit observer reports when it has.
        return hosted.observesCommandEnd() ? { status: 'requested' } : incompleteStopSession('runner_exit_observer_unavailable');
      }
    }
    let runnersExited = await waitForStoppedRunnersExit();
    if (!runnersExited && confirmedExitedPids.length === pidsToStop.length) {
      logWarning(`[DAEMON RUN] Dead runner exit settlement was incomplete for session ${normalizedSessionId}`);
      return incompleteStopSession('runner_exit_timeout');
    }
    if (!runnersExited && options?.ordinaryEndOnly) {
      return incompleteStopSession('runner_exit_timeout');
    }
    if (!runnersExited) {
      logWarning(
        `[DAEMON RUN] Timed out waiting for tracked runner exit; escalating to forced termination for session ${normalizedSessionId}`,
      );
      let forceSignaledAny = false;
      const exitedBeforeForcePids = new Set<number>();
      for (const pid of pidsToStop) {
        if (
          await haveTrackedRunnersExited([pid])
        ) {
          exitedBeforeForcePids.add(pid);
          continue;
        }
        const expectedSession = expectedTrackedSessionsByPid.get(pid);
        // Never force a host pid: the host already reported (or will report) this Session's end.
        const runner = expectedRunnerIdentities.get(pid);
        if (!expectedSession || expectedSession.hostedSession || !runner) continue;
        forceSignaledAny = await forceKillTrackedRunner({
          runner,
          expectedSession,
          normalizedSessionId,
          // The captured remainder owns descendants and their current lifecycle
          // admission. Do not bypass it when this exact runner needs escalation.
          // Disconnected-host recovery without that owner retains tree cleanup.
          tree: !params.ownerRemainder,
          claimSignalAuthority: () => claimSignalAuthority(pid, signaledPids.includes(pid)),
          isSignalAuthorityCurrent: () => isCapturedTrackedRunnerCurrent(pid),
          logPidReuseRefusal,
          terminateTargets,
        }) || forceSignaledAny;
      }

      if (exitedBeforeForcePids.size === pidsToStop.length || forceSignaledAny) {
        runnersExited = await waitForStoppedRunnersExit();
      } else if (params.areTrackedRunnersExited) {
        // Identity inspection may await OS discovery while the runner exits.
        // Refusing to signal is not liveness evidence; retain the canonical positive-death proof.
        runnersExited = await haveTrackedRunnersExited(pidsToStop)
          && await waitForStoppedRunnersExit();
      }
      if (!runnersExited) {
        logWarning(
          `[DAEMON RUN] Forced termination did not prove tracked runner exit; preserving terminal host for session ${normalizedSessionId}`,
        );
        return incompleteStopSession('runner_exit_timeout');
      }
    }

    logger.infoFile('[DAEMON STOP] Runner exit proven', {
      sessionId: normalizedSessionId,
      elapsedMs: Date.now() - stopStartedAtMs,
      trackedRunnerCount: pidsToStop.length,
    });
    const incompleteRemainderStop = (remainder: OwnerRemainderResult, effectAttempted?: true): StopSessionResult => {
      logWarning(`[DAEMON RUN] Session remainder cleanup was incomplete for ${normalizedSessionId}`, remainder);
      return incompleteStopSession(remainder.processFailure
        ? 'process_owner_observation_unavailable' : 'runner_signal_incomplete',
      remainder.processFailure, effectAttempted === true ? { effectAttempted } : undefined);
    };
    if (params.ownerRemainder && pidsToStop.length > 0) {
      const expectedSessions = [...expectedTrackedSessionsByPid.values()];
      const completedCaptures = new Set(expectedSessions.filter((session) => session.ownerRemainderResult)
        .map((session) => session.ownerRemainderCapture ?? capturedRemainder));
      const pendingCaptures = new Set(expectedSessions.filter((session) => !session.ownerRemainderResult)
        .map((session) => session.ownerRemainderCapture ?? capturedRemainder)
        .filter((capture) => !completedCaptures.has(capture)));
      const remainders = [
        ...expectedSessions.flatMap((session) => session.ownerRemainderResult ? [session.ownerRemainderResult] : []),
        ...await Promise.all([...pendingCaptures].map((capture) => params.ownerRemainder!.end(remainderOwner, capture))),
      ];
      const incompleteRemainder = remainders.find((remainder) => remainder.status !== 'complete');
      if (incompleteRemainder) {
        return incompleteRemainderStop(incompleteRemainder);
      }
    }
    const retirementStartedAtMs = Date.now();
    if (legacyRecoveryEvidence) {
      return await retireLegacyAttachmentAfterPositiveDeath(legacyRecoveryEvidence, {
        runnerExitProven: true,
        exitedRunnerPids: resolvePhysicalRunners(pidsToStop.filter(pid => !hostedSessionForPid(pid)))
          .map(({ pid }) => pid),
      });
    }

    if (attachmentInfo?.version === 3) return await releaseBorrowedAttachment(attachmentInfo);

    if (attachmentInfo?.version === 2) {
      if (!terminalHostAdapterForDisposition) {
        return incompleteStopSession('terminal_host_adapter_unavailable');
      }
      let remainderStopFailure: StopSessionResult | undefined;
      const disposition = await executeTerminalHostDisposition({
        happyHomeDir: configuration.happyHomeDir,
        sessionId: normalizedSessionId,
        expectedAttachmentId: attachmentInfo.attachmentId,
        expectedAttachmentInfo: attachmentInfo,
        intent: { kind: 'destroy_owned_host', reason: 'explicit_user_stop' },
        adapter: terminalHostAdapterForDisposition,
        readAttachmentState: readHostAttachmentState,
        removeAttachmentInfo: params.removeHostAttachmentInfo ?? removeTerminalHostAttachmentInfo,
        beforeDescriptorRetirement: async ({ attachmentInfo: currentAttachmentInfo }) => {
          logger.infoFile('[DAEMON STOP] Exact host disposal proven', {
            sessionId: normalizedSessionId,
            elapsedMs: Date.now() - retirementStartedAtMs,
          });
          if (params.ownerRemainderAfterTerminalDisposal) {
            const remainder = await params.ownerRemainderAfterTerminalDisposal.end(remainderOwner);
            if (remainder.status !== 'complete') {
              remainderStopFailure = incompleteRemainderStop(remainder, true);
              // Keep the exact descriptor for a retry, but return the typed process failure below.
              throw new Error('terminal_owner_remainder_incomplete');
            }
          }
          const serviceabilityStartedAtMs = Date.now();
          if (params.retireExactTerminalControlServiceability && retiredTerminalMode) {
            await params.retireExactTerminalControlServiceability({
              ...(options?.metadataContext ? { metadataContext: options.metadataContext } : {}),
              happyHomeDir: configuration.happyHomeDir,
              sessionId: normalizedSessionId,
              attachmentInfo: currentAttachmentInfo,
              terminalMode: retiredTerminalMode,
              stoppedAt: Date.now(),
              ...(options?.lifecycleStateReason ? { lifecycleStateReason: options.lifecycleStateReason } : {}),
            });
          }
          logger.infoFile('[DAEMON STOP] Control serviceability retirement completed', {
            sessionId: normalizedSessionId,
            elapsedMs: Date.now() - serviceabilityStartedAtMs,
          });
        },
      });
      if (remainderStopFailure) return remainderStopFailure;
      if (disposition.status === 'destroyed' && disposition.retirementFailed) {
        logWarning('[DAEMON RUN] Exact terminal host was destroyed but control serviceability retirement failed', {
          sessionId: normalizedSessionId,
          attachmentId: attachmentInfo.attachmentId,
        });
        return incompleteStopSession('terminal_control_serviceability_retirement_failed', undefined, { failureCause: disposition.failureCause });
      }
      if (disposition.status === 'destroyed' && disposition.descriptorRetained) {
        return incompleteStopSession('terminal_attachment_descriptor_retirement_failed', undefined, { failureCause: disposition.failureCause });
      }
      // A concurrent confirmed-dead recovery can own the same exact retirement.
      const attachmentRetired = disposition.status === 'destroyed' || disposition.status === 'retired';
      if (attachmentRetired && params.onExactTerminalAttachmentRetired) {
        await params.onExactTerminalAttachmentRetired({
          happyHomeDir: configuration.happyHomeDir,
          sessionId: normalizedSessionId,
          attachmentInfo,
        }).catch((error) => {
          logWarning(`[DAEMON RUN] Failed to record terminal host retirement for session ${normalizedSessionId}`, error);
        });
      }
      if (attachmentRetired) {
        logger.infoFile('[DAEMON STOP] Exact attachment retirement completed', {
          sessionId: normalizedSessionId,
          elapsedMs: Date.now() - retirementStartedAtMs,
          totalElapsedMs: Date.now() - stopStartedAtMs,
        });
        return { status: 'stopped' };
      }
      return disposition.status === 'parked'
        ? incompleteStopSession(mapDispositionFailureReason(disposition.reason), undefined, { failureCause: disposition.failureCause })
        : incompleteStopSession('destroy_failed', undefined, { failureCause: disposition.failureCause });
    }
    return await retireAbsentRunnerServiceability();
  };
}
