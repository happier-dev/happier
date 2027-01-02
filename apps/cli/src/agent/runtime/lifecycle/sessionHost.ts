import { AsyncResource } from 'node:async_hooks';
import type { EventEmitter } from 'node:events';

import { logger } from '@/ui/logger';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import {
  serveLocalSessionHost,
  SESSION_HOST_HANDOVER_EXIT_CODE,
  SessionHostClosingError,
  type LocalSessionHostAdmission,
  type SessionHostAddRequest,
  type SessionHostCommandEnd,
  type SessionHostLaunchRecordV1,
  type LocalSessionHostEndResult,
  type SessionHostStopOptions,
} from '@/session/transport/rpc/localSessionRpcChannel';
import { projectSessionLiveWorkItems, readSessionLiveWorkEligibility } from '@/agent/runtime/session/input/sessionLiveWorkEligibility';
import { shareAccountUpdatesInThisProcess } from '@/api/session/accountUpdatesSocketSharing';
import { createHostedSessionHttpTransport } from '@/utils/proxy/agents';

import { readHostedSessionScope, runAddedHostedSession, saveHostedSessionForHandover, type HostedSessionScope } from './hostedSessionScope';
import { registerRunnerTerminationHandlers, requestHostedSessionTermination, type RunnerTerminationHandlerRegistration } from './runnerTerminationHandlers';
import { computeRunnerTerminationOutcome, type RunnerTerminationEvent } from './runnerTerminationOutcome';
import type { ProcessBirthWitness } from '@/daemon/processIdentity';
import type { OfferedCommand } from '@/terminal/lent/borrower';

export { SESSION_HOST_READY_LINE } from '@/session/transport/rpc/localSessionRpcChannel';

export type SessionHost = Readonly<{
  /** Same contract as the daemon's add call: resolves with the Session's exit code when it ends. */
  addSession(request: SessionHostAddRequest): Promise<SessionHostCommandEnd>;
  endSession(trackingKey: string, stop?: SessionHostStopOptions): LocalSessionHostEndResult;
  /** This running Session's end, for a daemon that re-observes it after a restart. */
  watchSession(trackingKey: string): Promise<SessionHostCommandEnd> | null;
  /** Hand every Session to a newer host (see `LocalSessionHostAdmission.handOver`). */
  handOver(): boolean;
  /** Keep the host for a Session about to be created (see `LocalSessionHostAdmission.hold`). */
  hold(): () => void;
  /** Settles with the typed command this process stopped hosting for. */
  whenLent: Promise<OfferedCommand>;
  /** Settles after idle retirement or process termination. */
  whenEnded: RunnerTerminationHandlerRegistration['whenTerminated'];
}>;

/**
 * One process that runs many daemon-started Sessions. Each added Session runs the ordinary runner
 * command (its own argv, environment and working directory) inside its own hosted Session scope; a
 * Session that fails or is stopped ends only itself. The host holds its own registration with the
 * process termination owner, so the process lives while the host runs and signals still fan out to
 * every Session. It stays warm when idle until explicitly retired. A daemon
 * that expects a Session soon (a New Session intent) holds the host and preloads the runner.
 */
export async function startSessionHost(params: Readonly<{
  /**
   * Runs one Session's runner command line (the CLI dispatch in production) with the launch facts
   * its daemon admitted, inside that Session's scope.
   */
  runSessionCommand: (
    argv: readonly string[],
    launch: SessionHostLaunchRecordV1,
    bindInstalledAccountContact: (token: string) => boolean,
  ) => Promise<void>;
  /** The daemon that launched this host: the only caller admitted on its endpoint. */
  readTrustedCaller: () => Promise<ProcessBirthWitness | null>;
  holdAccountCurrentness?: LocalSessionHostAdmission['holdAccountCurrentness'];
  holdHomeFeatures?: LocalSessionHostAdmission['holdHomeFeatures'];
  /** Loads the runner code a Session command runs. A rejection means its modules did not load. */
  preloadSessionRunner?: () => Promise<unknown>;
  /** Loads the rest of what a Session starts with. A rejection means its modules did not load. */
  preloadSessionRuntime?: () => Promise<unknown>;
  /** Loads the modules a typed start needs besides. Optional warm-up reads handle their own failures. */
  preloadTypedCommand?: () => Promise<unknown>;
  process?: Pick<EventEmitter, 'on' | 'removeListener'>;
  exit?: (code: number) => void;
}>): Promise<SessionHost> {
  type InstalledAccount = NonNullable<SessionHostLaunchRecordV1['account']>;
  type HostedCommand = {
    scope: HostedSessionScope | null;
    ended: Promise<SessionHostCommandEnd>;
    installedAccount?: InstalledAccount;
  };
  const sessions = new Map<string, HostedCommand>();
  type Revocation = Extract<RunnerTerminationEvent, { kind: 'account_access_revoked' }>;
  let accountRevocation: Readonly<{ account: InstalledAccount; event: Revocation; exitCode: number }> | undefined;
  const matchesAccount = (candidate: InstalledAccount | undefined, account: InstalledAccount): boolean =>
    candidate?.accountId === account.accountId && candidate.credentialEpoch === account.credentialEpoch;
  const retainAccountRevocation = (scope: HostedSessionScope, event: Revocation): void => {
    scope.failureCause = {
      phase: 'authentication', failureReason: 'authentication_required', code: event.kind,
      httpStatus: event.statusCode, retryable: false,
    };
  };
  // Every hosted Session of one Account shares one Account update connection.
  shareAccountUpdatesInThisProcess();
  let closing = false;
  let handoverRequested = false;
  let checkingHandover = false;
  let workChanges = 0;
  let holds = 0;
  let pendingAdmissions = 0;
  let runnerPreload: Promise<void> | undefined;
  let runtimePreload: Promise<void> | undefined;
  let typedCommandPreload: Promise<void> | undefined;
  let pendingPreloads = 0;
  let idleReclaim: import('node:inspector').Session | null = null;
  let reclaimUnavailable = false;
  let retireEndpoint: (() => Promise<void>) | null = null;
  // Sessions a hand-over has not saved yet.
  const unsaved = new Set<string>();
  let exited = false;
  const exit = (code: number): void => {
    if (exited) return;
    exited = true;
    if (unsaved.size > 0) {
      logger.warn('[session-host] Ending a hand-over that could not save the last output of these Sessions', { trackingKeys: [...unsaved] });
      logger.flushSync();
    }
    for (const { scope } of sessions.values()) {
      if (scope) logger.flushSync(scope);
    }
    (params.exit ?? ((exitCode: number) => process.exit(exitCode)))(code);
  };
  const disconnectIdleReclaim = (): void => {
    const session = idleReclaim;
    idleReclaim = null;
    session?.disconnect();
  };
  const termination = registerRunnerTerminationHandlers({
    process: params.process ?? process,
    exit,
    onTerminate: async (event) => {
      closing = true;
      disconnectIdleReclaim();
      // A starting Session binds Stop before it joins the process signal handler.
      const ending = event.kind === 'signal' ? [...sessions.values()].map(({ scope, ended }) => {
        if (scope) requestHostedSessionTermination(scope, event);
        return ended;
      }) : [];
      try {
        if (event.kind === 'account_access_revoked') {
          logger.infoFile('[session-host] Exiting after Account authentication refusal', { terminationKind: event.kind, statusCode: event.statusCode });
          logger.flushSync();
        }
      } finally {
        await retireEndpoint?.();
      }
      await Promise.all(ending);
      if (event.kind === 'exit') await saveForHandover();
    },
  });
  const isIdle = (): boolean => sessions.size === 0 && holds === 0 && !closing;
  const reportReclaimUnavailable = (error: unknown): void => {
    reclaimUnavailable = true;
    logger.warnLocalFile('[session-host] Idle memory reclaim unavailable', {
      error: error instanceof Error ? error.message : String(error),
    });
  };
  const reclaimIdleMemory = (): void => {
    if (!isIdle() || pendingPreloads > 0 || idleReclaim || reclaimUnavailable) return;
    try {
      const inspector: typeof import('node:inspector') | undefined = process.getBuiltinModule('node:inspector');
      if (!inspector) {
        reportReclaimUnavailable('Node Inspector is not available');
        return;
      }
      const session = new inspector.Session();
      session.connect();
      idleReclaim = session;
      // V8 calls back while its heap-profiler lock is held. Disconnect after it unwinds.
      session.post('HeapProfiler.collectGarbage', error => queueMicrotask(() => {
        if (idleReclaim !== session) return;
        disconnectIdleReclaim();
        if (error) reportReclaimUnavailable(error);
      }));
    } catch (error) {
      disconnectIdleReclaim();
      reportReclaimUnavailable(error);
    }
  };
  const stopIfIdle = (): boolean => {
    if (!isIdle()) return false;
    closing = true;
    termination.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
    return true;
  };

  const lent = Promise.withResolvers<OfferedCommand>();
  const lendIfIdle = async (socketPath: string): Promise<(() => void) | null> => {
    if (!isIdle()) return null;
    await Promise.all([runnerPreload, runtimePreload, typedCommandPreload]);
    if (!isIdle()) return null;
    const { readOfferedCommand } = await import('@/terminal/lent/borrower');
    const offered = await readOfferedCommand(socketPath);
    if (!offered) return null;
    if (!isIdle() || pendingPreloads > 0) {
      offered.socket.destroy();
      return null;
    }
    closing = true;
    disconnectIdleReclaim();
    // The typed command installs its own signal and failure handling.
    termination.dispose();
    return () => { void Promise.resolve(retireEndpoint?.()).then(() => lent.resolve(offered), lent.reject); };
  };

  const finishClosing = (): void => {
    if (!closing || sessions.size > 0) return;
    if (accountRevocation) termination.requestTermination(accountRevocation.event);
    // An Add already on the endpoint must receive its refusal before the socket closes.
    else if (pendingAdmissions === 0) termination.requestTermination({ kind: 'signal', signal: 'SIGTERM' });
  };
  const addSession = (request: SessionHostAddRequest): Promise<SessionHostCommandEnd> => {
    if (closing || handoverRequested) throw new SessionHostClosingError('The session host is ending');
    if (sessions.has(request.trackingKey)) throw new Error('This Session is already hosted');
    disconnectIdleReclaim();
    let resolveEnded!: (end: SessionHostCommandEnd) => void;
    const session: HostedCommand = {
      scope: null,
      ended: new Promise<SessionHostCommandEnd>((resolve) => { resolveEnded = resolve; }),
    };
    const httpTransport = createHostedSessionHttpTransport();
    sessions.set(request.trackingKey, session);
    onWorkChanged();
    let ended = false;
    const end = (exitCode: number, observedProviderSessionId?: string): void => {
      if (ended) return;
      ended = true;
      httpTransport.retire();
      const failureCause = session.scope?.failureCause;
      // Process-wide async resources can outlive the Session that first used them.
      if (session.scope) {
        session.scope.termination = null;
        logger.flushSync(session.scope);
      }
      const reportEnd = (): void => {
        sessions.delete(request.trackingKey);
        const settledExitCode = accountRevocation && failureCause?.code === accountRevocation.event.kind
          ? accountRevocation.exitCode : exitCode;
        resolveEnded({ exitCode: settledExitCode, ...(failureCause ? { failureCause } : {}),
          ...(observedProviderSessionId ? { observedProviderSessionId } : {}) });
        finishClosing();
        reclaimIdleMemory();
        onWorkChanged();
      };
      // The daemon can launch a replacement as soon as it receives this exit. A shared host
      // stays alive, so its PID would still make an unreleased runner lock appear active.
      const releaseRunnerOwnership = session.scope?.releaseRunnerOwnership;
      if (releaseRunnerOwnership) {
        void releaseRunnerOwnership().then(reportEnd, () => {
          reportEnd();
          logger.warn('[session-host] Session runner ownership release failed');
        });
      } else {
        reportEnd();
      }
    };
    const launch = request.launch ?? {};
    // Admission can throw while parsing policy, before the async command starts.
    void (async () => {
      await runAddedHostedSession({ environment: { ...request.env }, workingDirectory: request.cwd, end, httpTransport, onWorkChanged,
        ...(launch.runnerBootstrap ? { runnerBootstrap: launch.runnerBootstrap } : {}),
        ...(request.accountChangesCheckpoint ? { accountChangesCheckpoint: request.accountChangesCheckpoint } : {}) }, async () => {
        const scope = readHostedSessionScope();
        session.scope = scope ?? null;
        await params.runSessionCommand(request.argv, launch, (token) => {
          const account = launch.account;
          if (!scope || !account) return true;
          if (accountRevocation && matchesAccount(account, accountRevocation.account)) {
            retainAccountRevocation(scope, accountRevocation.event);
            return false;
          }
          session.installedAccount = account;
          const admittedHome = normalizeServerHttpBaseUrl(resolveServerHttpBaseUrl());
          scope.readAdmittedInstalledAccountId = (observedToken, serverHttpBaseUrl) =>
            observedToken === token && normalizeServerHttpBaseUrl(serverHttpBaseUrl) === admittedHome ? account.accountId : undefined;
          scope.onInstalledAccountAuthRefusal = (refusal, observedToken) => {
            if (accountRevocation || ended || observedToken !== token) return;
            closing = true;
            const event = { kind: refusal.reasonCode, statusCode: refusal.statusCode } satisfies Revocation;
            accountRevocation = { account, event, exitCode: computeRunnerTerminationOutcome(event).exitCode };
            for (const command of sessions.values()) {
              if (command.scope && matchesAccount(command.installedAccount, account)) {
                retainAccountRevocation(command.scope, event);
                requestHostedSessionTermination(command.scope, event);
              }
            }
          };
          return true;
        }).catch((error: unknown) => {
          logger.warn('[session-host] Session command failed', {
            error: error instanceof Error ? error.message : String(error),
          });
          end(1);
        });
      });
    })().then(() => end(0), (error: unknown) => {
      logger.warn('[session-host] Session command failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      end(1);
    });
    return session.ended;
  };
  const endSession = (trackingKey: string, stop?: SessionHostStopOptions): LocalSessionHostEndResult => {
    const scope = sessions.get(trackingKey)?.scope;
    if (!scope) return { status: 'not_hosted' };
    requestHostedSessionTermination(scope, { kind: 'signal', signal: 'SIGTERM', ...stop });
    return { status: 'termination_requested' };
  };
  const watchSession = (trackingKey: string) => sessions.get(trackingKey)?.ended ?? null;
  const readSessionLiveWork = (trackingKey: string) => sessions.get(trackingKey)?.scope?.readLiveWork?.() ?? null;
  const preload = async (part: 'Runner' | 'Runtime' | 'Typed command', load: () => Promise<unknown>): Promise<void> => {
    if (closing) return;
    pendingPreloads += 1;
    try {
      await load();
    } catch (error) {
      logger.warn(`[session-host] ${part} preload failed`, { error: error instanceof Error ? error.message : String(error) });
      if (!closing) {
        // A failed import stays failed in this process. Refuse new work while existing Sessions drain normally.
        closing = true;
        finishClosing();
      }
    } finally {
      pendingPreloads -= 1;
    }
  };
  const hold: LocalSessionHostAdmission['hold'] = (kind) => {
    if (closing) throw new SessionHostClosingError('The session host is ending');
    holds += 1;
    const speculative = kind === 'intent' || kind === 'warmth' || kind === 'terminal';
    if (!speculative) pendingAdmissions += 1;
    disconnectIdleReclaim();
    // A Spawn or an Add already admitted to this endpoint takes priority over speculative work.
    if (speculative && pendingAdmissions === 0) {
      if (params.preloadSessionRunner) runnerPreload ??= preload('Runner', params.preloadSessionRunner);
      if (kind !== 'warmth' && params.preloadSessionRuntime) {
        const { preloadSessionRuntime } = params;
        runtimePreload ??= Promise.resolve(runnerPreload).then(() => preload('Runtime', preloadSessionRuntime));
        const { preloadTypedCommand } = params;
        if (kind === 'terminal' && preloadTypedCommand) typedCommandPreload ??= runtimePreload.then(() => preload('Typed command', preloadTypedCommand));
      }
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      holds -= 1;
      if (!speculative) {
        pendingAdmissions -= 1;
        finishClosing();
      }
    };
  };
  // Transfer held Agents with outstanding work. The newer host replays only
  // the output this host never delivered.
  const saveForHandover = async (): Promise<void> => {
    try {
      for (const trackingKey of sessions.keys()) unsaved.add(trackingKey);
      const { handOverSessionHolderClients, pauseSessionHolderDelivery } = await import('@/subprocess/supervision/sessionHolder');
      // Agent output this host took is already acknowledged, so the newer host never replays it:
      // stop taking more (it stays in the holders for the newer host), then save what was taken.
      pauseSessionHolderDelivery();
      await Promise.all([...sessions].map(async ([trackingKey, session]) => {
        if (session.scope) await saveHostedSessionForHandover(session.scope);
        unsaved.delete(trackingKey);
      }));
      await handOverSessionHolderClients();
    } catch (error) {
      logger.warn('[session-host] Handover flush failed', { error: error instanceof Error ? error.message : String(error) });
    }
  };
  const exitForHandover = (): void => {
    closing = true;
    // The termination owner bounds the saves: a Session that can't save must not keep a host alive that nobody can reach.
    termination.requestTermination({ kind: 'exit', code: SESSION_HOST_HANDOVER_EXIT_CODE });
    // It ends a process with its last Session. Here they stay: ending one would end its Agent.
    void termination.whenTerminated.then(() => exit(SESSION_HOST_HANDOVER_EXIT_CODE));
  };
  // Not every Agent has a holder, and no active Run or open request does.
  const readHandoverDisposition = async ({ scope }: HostedCommand): Promise<'working' | 'transfer' | 'end'> => {
    if (!scope?.readLiveWork || scope.activeRunCount) return 'working';
    // A read that fails proves nothing settled.
    const work = await scope.readLiveWork({ forHandover: true }).catch(() => null);
    if (work === null || !readSessionLiveWorkEligibility(projectSessionLiveWorkItems(work)).eligible) return 'working';
    return work.needsHandover ? 'transfer' : 'end';
  };
  const handOverWhenSettled = async (): Promise<void> => {
    if (checkingHandover) return;
    checkingHandover = true;
    try {
      while (!closing) {
        const changesBeforeRead = workChanges;
        const commands = await Promise.all([...sessions].map(async ([trackingKey, command]) => ({
          trackingKey, command, disposition: await readHandoverDisposition(command),
        })));
        // Work that arrived during these reads makes them stale: read again before ending anything.
        if (closing || changesBeforeRead !== workChanges) continue;
        const idle = commands.filter(({ disposition }) => disposition === 'end');
        if (idle.length > 0) {
          // Keep the endpoint open for each ordinary exit. Its Watch reports completion,
          // and the daemon's exit owner still delivers any finished Run waiting on it.
          for (const { trackingKey } of idle) endSession(trackingKey);
          await Promise.all(idle.map(({ command }) => command.ended));
          continue;
        }
        if (commands.every(({ disposition }) => disposition === 'transfer')) exitForHandover();
        return;
      }
    } finally {
      checkingHandover = false;
    }
  };
  // Bound to the host: a Session reports its change from its own scope, and the hand-over serves them all.
  const onWorkChanged = AsyncResource.bind((): void => {
    workChanges += 1;
    if (handoverRequested) void handOverWhenSettled();
  });
  const handOver = (): boolean => {
    if (closing) return false;
    handoverRequested = true;
    void handOverWhenSettled();
    return true;
  };

  try {
    retireEndpoint = await serveLocalSessionHost({ addSession, endSession, watchSession, readSessionLiveWork, handOver, hold,
      isIdle, stopIfIdle, lendIfIdle,
      holdAccountCurrentness: params.holdAccountCurrentness,
      holdHomeFeatures: params.holdHomeFeatures,
      readTrustedCaller: params.readTrustedCaller });
  } catch (error) {
    closing = true;
    termination.dispose();
    throw error;
  }
  return {
    addSession,
    endSession,
    watchSession,
    handOver,
    hold: () => hold('intent'),
    whenLent: lent.promise,
    whenEnded: termination.whenTerminated,
  };
}
