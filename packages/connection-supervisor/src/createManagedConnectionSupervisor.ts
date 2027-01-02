import { deriveManagedConnectionReason } from './managedConnectionEvents.js';
import { computeManagedConnectionBackoffMs } from './reconnectBackoff.js';
import { readinessProbeFailure } from './readinessProbeFailure.js';
import type {
  ManagedProbeReportScope,
  ManagedConnectionState,
  ManagedConnectionSupervisor,
  ManagedConnectionSupervisorConfig,
  ManagedConnectionTransport,
  ReadinessProbeResult,
  TransportDisconnectEvent,
} from './managedConnectionTypes.js';

function readProbeErrorMessage(probe: ReadinessProbeResult | undefined, fallback: string | null): string | null {
  if (!probe || probe.status === 'ready') return fallback;
  return probe.errorMessage ?? fallback;
}

function classifyTransportError(
  config: ManagedConnectionSupervisorConfig,
  error: unknown,
): Exclude<ReadinessProbeResult, Readonly<{ status: 'ready' }>> {
  const refusal = readinessProbeFailure(error);
  return refusal.failure ? refusal : config.classifyTransportErrorToProbeResult?.(error) ?? refusal;
}

function readAnnouncedRetryDelayMs(probe: ReadinessProbeResult | undefined): number | null {
  if (probe?.status !== 'retry_later') return null;
  const { retryAfterMs } = probe;
  if (typeof retryAfterMs !== 'number' || !Number.isFinite(retryAfterMs)) return null;
  return Math.max(1, retryAfterMs);
}

function initialState(): ManagedConnectionState {
  return {
    phase: 'idle',
    reason: null,
    attempt: 0,
    nextRetryAt: null,
    lastConnectedAt: null,
    lastDisconnectedAt: null,
    lastErrorMessage: null,
  };
}

export function createManagedConnectionSupervisor(
  config: ManagedConnectionSupervisorConfig,
): ManagedConnectionSupervisor {
  let state = initialState();
  let currentTransport: ManagedConnectionTransport | null = null;
  let retryTimer: { handle: ReturnType<typeof setTimeout>; announced: boolean } | null = null;
  let isStarted = false;
  let isStopped = false;
  let reconnectAttempt = 0;
  // Remember an announced wait until reconnect so maintenance leaves no backoff history.
  let waitingOnAnnouncedRetry = false;
  let generation = 0;
  let detachCurrentListeners: Array<() => void> = [];
  let startInFlight: Promise<void> | null = null;
  let cancelVerification: (() => void) | null = null;
  const maxFastRetries =
    Number.isFinite(config.maxFastRetries) ? Math.max(0, Math.floor(config.maxFastRetries)) : 0;

  function publish(next: ManagedConnectionState): void {
    state = next;
    config.onStateChange?.(state);
  }

  function publishConnecting(attempt: number, initial = false): void {
    const { failure: _failure, ...current } = state;
    publish({
      ...current,
      phase: 'connecting',
      reason: initial ? 'initial_connect' : state.reason,
      attempt,
      nextRetryAt: null,
      lastErrorMessage: null,
    });
  }

  /**
   * The step for the next failure. A connection that held at least as long as that step's pause was stable, so
   * its outage starts from the first step again; one that keeps dropping sooner keeps getting longer pauses.
   */
  function nextRetryAttempt(previous: number): number {
    const next = Math.max(1, previous + 1);
    if (state.phase !== 'online' || state.lastConnectedAt === null) return next;
    const pauseMs = computeManagedConnectionBackoffMs({
      attempt: next, minMs: config.backoffMinMs, maxMs: config.backoffMaxMs, jitterRatio: 0,
    });
    return Date.now() - state.lastConnectedAt >= pauseMs ? 1 : next;
  }

  function clearRetryTimer(): void {
    if (!retryTimer) return;
    clearTimeout(retryTimer.handle);
    retryTimer = null;
  }

  function detachTransportListeners(): void {
    for (const detach of detachCurrentListeners.splice(0)) {
      detach();
    }
  }

  async function disposeTransport(transport: ManagedConnectionTransport, params: { intentional?: boolean } = {}): Promise<void> {
    try {
      await transport.disconnect({ intentional: params.intentional === true });
    } catch {}
    await transport.destroy().catch(() => {});
  }

  async function cleanupTransport(params: { intentional?: boolean } = {}): Promise<void> {
    cancelVerification?.();
    const transport = currentTransport;
    currentTransport = null;
    detachTransportListeners();
    if (transport) await disposeTransport(transport, params);
  }

  async function establishConnection(params: { initial?: boolean; attempt: number }): Promise<{ error: unknown } | undefined> {
    const localGeneration = ++generation;
    clearRetryTimer();
    if (currentTransport) {
      await cleanupTransport();
    }
    if (isStopped) return;

    // Starts use attempt zero; retries already publish before their readiness probe.
    if (params.attempt === 0) publishConnecting(params.attempt, params.initial);

    if (params.initial && config.probeBeforeInitialConnect) {
      const probe = await config.probeReadiness().catch(readinessProbeFailure);
      if (localGeneration !== generation || isStopped) return;

      const initialProbeAttempt = Math.max(1, params.attempt + 1);
      if (probe.status === 'auth_failed') {
        publish({
          ...state,
          phase: 'auth_failed',
          reason: deriveManagedConnectionReason({ probe }),
          attempt: initialProbeAttempt,
          nextRetryAt: null,
          lastErrorMessage: readProbeErrorMessage(probe, state.lastErrorMessage),
        });
        await config.onAuthFailed?.({ state, probe });
        return;
      }

      if (probe.status !== 'ready') {
        const delayMs =
          readAnnouncedRetryDelayMs(probe)
          ?? computeManagedConnectionBackoffMs({
            attempt: initialProbeAttempt,
            minMs: config.backoffMinMs,
            maxMs: config.backoffMaxMs,
            jitterRatio: config.jitterRatio,
          });
        scheduleReconnect(initialProbeAttempt, delayMs, probe);
        return;
      }
    }

    let transport: ManagedConnectionTransport;
    try {
      transport = config.createTransport();
    } catch (error) {
      const classified = classifyTransportError(config, error);
      // A local construction failure cannot be repaired by network backoff.
      // Keep constructor details out of the state shared by observers.
      const probe = { ...classified, errorMessage: 'Connection transport construction failed' };
      await applyExternallyReportedProbeResult(
        probe.status === 'server_unreachable' && !probe.failure
          ? { ...probe, failure: { code: 'action_failed', retryable: false } }
          : probe,
        { generation: localGeneration },
      );
      return { error };
    }
    currentTransport = transport;
    const markTransportConnected = observeTransport(transport, localGeneration, params);

    try {
      await transport.connect();
      if (transport.isConnected()) markTransportConnected();
    } catch (error) {
      if (localGeneration !== generation || isStopped) return;
      await applyExternallyReportedProbeResult(classifyTransportError(config, error), { generation: localGeneration });
    }
  }

  function observeTransport(
    transport: ManagedConnectionTransport,
    localGeneration: number,
    params: { initial?: boolean; attempt: number },
  ): () => void {
    const markTransportConnected = () => {
      if (
        localGeneration !== generation
        || isStopped
        || currentTransport !== transport
        || state.phase === 'online'
      ) {
        return;
      }
      // Defensive: if we previously scheduled a reconnect timer (e.g. from a transient connect_error) and the
      // transport still ends up connected, ensure we don't reconnect again later from the stale timer.
      clearRetryTimer();
      const now = Date.now();
      // A server-announced wait says nothing about the connection's health, so it must not leave backoff history behind.
      reconnectAttempt = waitingOnAnnouncedRetry ? 0 : params.attempt;
      waitingOnAnnouncedRetry = false;
      publish({
        phase: 'online',
        reason: params.initial ? 'initial_connect' : state.reason,
        attempt: params.attempt,
        nextRetryAt: null,
        lastConnectedAt: now,
        lastDisconnectedAt: state.lastDisconnectedAt,
        lastErrorMessage: null,
      });
      void config.onConnected?.({ state });
    };

    detachCurrentListeners = [
      transport.onConnected(markTransportConnected),
      transport.onDisconnected((event) => {
        if (localGeneration !== generation || isStopped) return;
        void handleDisconnect(event);
      }),
      transport.onError((error) => {
        if (localGeneration !== generation || isStopped) return;
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (state.phase === 'connecting' && currentTransport === transport && transport.isConnected() !== true) {
          const classifiedProbe = config.classifyTransportErrorToProbeResult?.(error) ?? null;
          if (classifiedProbe) {
            void applyExternallyReportedProbeResult(classifiedProbe, { generation: localGeneration });
            return;
          }
          const nextAttempt = Math.max(1, state.attempt + 1);
          const delayMs =
            nextAttempt <= maxFastRetries
              ? Math.max(0, config.initialFastRetryDelayMs)
              : computeManagedConnectionBackoffMs({
                  attempt: nextAttempt,
                  minMs: config.backoffMinMs,
                  maxMs: config.backoffMaxMs,
                  jitterRatio: config.jitterRatio,
                });
          scheduleReconnect(nextAttempt, delayMs, {
            status: 'server_unreachable',
            errorMessage,
          });
          return;
        }
        publish({
          ...state,
          lastErrorMessage: errorMessage,
        });
      }),
    ];

    return markTransportConnected;
  }

  function verifyOnlineTransport(input: Parameters<NonNullable<ManagedConnectionSupervisor['verifyOnlineTransport']>>[0]): void {
    const incumbent = currentTransport;
    if (isStopped || cancelVerification || state.phase !== 'online' || !incumbent?.isConnected() || input.signal?.aborted) return;
    const scope = captureProbeReportScope();
    const controller = new AbortController();
    let candidate: ReturnType<typeof input.createCandidate> | undefined;
    let incumbentFailed = false;
    let candidateFailed = false;
    let failure: unknown;
    let timer: ReturnType<typeof setTimeout>;

    function discardCandidate(): void {
      if (!candidate) return;
      candidate.discard();
      void disposeTransport(candidate.transport, { intentional: true });
      candidate = undefined;
    }

    function finish(keepCandidate = false): void {
      clearTimeout(timer);
      cancelVerification = null;
      input.signal?.removeEventListener('abort', cancel);
      controller.abort();
      if (!keepCandidate) discardCandidate();
    }

    function cancel(): void { finish(); }

    function reportFailure(): void {
      if (!incumbentFailed || !candidateFailed) return;
      finish();
      if (input.isCurrent()) reportProbeResult(classifyTransportError(config, failure), scope);
    }

    async function dialCandidate(): Promise<void> {
      if (controller.signal.aborted) return;
      if (!input.isCurrent()) { finish(); return; }
      try {
        candidate = input.createCandidate();
        await candidate.transport.connect();
        if (controller.signal.aborted) return;
        await candidate.verify(controller.signal);
        if (controller.signal.aborted) return;
        if (!input.isCurrent()) { finish(); return; }
        if (!candidate.transport.isConnected() || !candidate.isReady()) {
          throw new Error('Replacement transport lost admission during verification');
        }

        finish(true);
        detachTransportListeners();
        clearRetryTimer();
        currentTransport = candidate.transport;
        observeTransport(candidate.transport, ++generation, { attempt: 0 });
        try {
          candidate.activate();
        } catch (error) {
          reportProbeResult(classifyTransportError(config, error), captureProbeReportScope());
        } finally {
          void disposeTransport(incumbent!, { intentional: true });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        candidateFailed = true;
        failure = error;
        discardCandidate();
        reportFailure();
      }
    }

    let candidateDialStarted = false;
    const startCandidateDial = () => {
      if (candidateDialStarted || controller.signal.aborted) return;
      candidateDialStarted = true;
      clearTimeout(timer);
      void dialCandidate();
    };

    cancelVerification = cancel;
    input.signal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(startCandidateDial, input.graceMs);
    void input.verifyIncumbent(controller.signal).then(() => {
      if (!controller.signal.aborted) finish();
    }, () => {
      if (controller.signal.aborted) return;
      incumbentFailed = true;
      // The incumbent has already failed; cancel the grace wait and dial the replacement immediately.
      startCandidateDial();
      reportFailure();
    });
  }

  async function applyExternallyReportedProbeResult(
    probe: Exclude<ReadinessProbeResult, Readonly<{ status: 'ready' }>>,
    scope: ManagedProbeReportScope,
  ): Promise<void> {
    if (isStopped) return;
    if (scope.generation !== generation) return;
    if (state.phase !== 'online' && state.phase !== 'connecting' && state.phase !== 'offline') return;
    const localGeneration = ++generation;
    clearRetryTimer();
    const nextAttempt = nextRetryAttempt(state.attempt);
    await cleanupTransport({ intentional: true });
    if (isStopped || localGeneration !== generation) {
      return;
    }

    if (probe.status === 'auth_failed') {
      publish({
        ...state,
        phase: 'auth_failed',
        reason: deriveManagedConnectionReason({ probe }),
        nextRetryAt: null,
        lastErrorMessage: readProbeErrorMessage(probe, state.lastErrorMessage),
      });
      void config.onAuthFailed?.({ state, probe });
      return;
    }

    const delayMs =
      readAnnouncedRetryDelayMs(probe)
      ?? (nextAttempt <= maxFastRetries
        ? Math.max(0, config.initialFastRetryDelayMs)
        : computeManagedConnectionBackoffMs({
          attempt: nextAttempt,
          minMs: config.backoffMinMs,
          maxMs: config.backoffMaxMs,
          jitterRatio: config.jitterRatio,
        }));

    scheduleReconnect(nextAttempt, delayMs, probe);
  }

  function captureProbeReportScope(): ManagedProbeReportScope {
    return { generation };
  }

  function reportProbeResult(
    probe: Exclude<ReadinessProbeResult, Readonly<{ status: 'ready' }>>,
    scope?: ManagedProbeReportScope,
  ): void {
    if (!scope) return;
    void applyExternallyReportedProbeResult(probe, scope);
  }

  async function runProbeAndReconnect(attempt: number): Promise<void> {
    if (isStopped) return;
    const localGeneration = generation;
    publishConnecting(attempt);
    const probe = await config.probeReadiness().catch(readinessProbeFailure);
    if (isStopped || localGeneration !== generation) return;

    if (probe.status === 'auth_failed') {
      publish({
        ...state,
        phase: 'auth_failed',
        reason: deriveManagedConnectionReason({ probe }),
        attempt,
        nextRetryAt: null,
        lastErrorMessage: readProbeErrorMessage(probe, state.lastErrorMessage),
      });
      await config.onAuthFailed?.({ state, probe });
      return;
    }

    if (probe.status !== 'ready') {
      const nextAttempt = attempt + 1;
      const delayMs =
        readAnnouncedRetryDelayMs(probe)
        ?? computeManagedConnectionBackoffMs({
          attempt: nextAttempt,
          minMs: config.backoffMinMs,
          maxMs: config.backoffMaxMs,
          jitterRatio: config.jitterRatio,
        });
      scheduleReconnect(nextAttempt, delayMs, probe);
      return;
    }

    await config.onBeforeReconnect?.({ attempt, state });
    if (isStopped || localGeneration !== generation) return;
    await establishConnection({ attempt });
  }

  function scheduleReconnect(attempt: number, delayMs: number, probe?: ReadinessProbeResult): void {
    if (isStopped) return;
    clearRetryTimer();
    const announced = readAnnouncedRetryDelayMs(probe) !== null;
    if (announced) waitingOnAnnouncedRetry = true;
    const now = Date.now();
    const failure = probe?.status === 'server_unreachable' ? probe.failure : undefined;
    const terminal = failure?.retryable === false;
    if (!terminal) {
      const handle = setTimeout(() => {
        retryTimer = null;
        void runProbeAndReconnect(attempt);
      }, Math.max(0, delayMs));
      retryTimer = { handle, announced };
    }
    publish({
      phase: 'offline',
      reason: deriveManagedConnectionReason({ probe }),
      attempt,
      nextRetryAt: terminal ? null : now + delayMs,
      lastConnectedAt: state.lastConnectedAt,
      lastDisconnectedAt: state.lastDisconnectedAt,
      lastErrorMessage: readProbeErrorMessage(probe, state.lastErrorMessage),
      ...(failure ? { failure } : {}),
    });
    if (terminal) void cleanupTransport({ intentional: true });
  }

  async function handleDisconnect(event: TransportDisconnectEvent): Promise<void> {
    cancelVerification?.();
    if (state.failure?.retryable === false) return;
    const disconnectGeneration = generation;
    const attempt = nextRetryAttempt(reconnectAttempt);
    reconnectAttempt = attempt;
    const now = Date.now();
    publish({
      phase: 'offline',
      reason: deriveManagedConnectionReason({ disconnectEvent: event }),
      attempt,
      nextRetryAt: null,
      lastConnectedAt: state.lastConnectedAt,
      lastDisconnectedAt: now,
      lastErrorMessage: event.error instanceof Error ? event.error.message : event.error ? String(event.error) : null,
    });
    await config.onDisconnected?.({ state, event });
    if (event.intentional || isStopped || disconnectGeneration !== generation || state.phase === 'auth_failed') {
      return;
    }

    const isFastRetry = attempt <= maxFastRetries;
    const delayMs = isFastRetry
      ? Math.max(0, config.initialFastRetryDelayMs)
      : computeManagedConnectionBackoffMs({
          attempt,
          minMs: config.backoffMinMs,
          maxMs: config.backoffMaxMs,
          jitterRatio: config.jitterRatio,
        });
    scheduleReconnect(attempt, delayMs);
  }

  return {
    async start(): Promise<void> {
      if (startInFlight && !isStopped) {
        await startInFlight;
        return;
      }

      const run = async (): Promise<void> => {
        const alreadyStarted = isStarted && !isStopped;
        if (alreadyStarted && (
          state.phase === 'online'
          || state.phase === 'connecting'
          || (state.phase === 'offline' && state.nextRetryAt !== null)
        )) {
          return;
        }
        isStarted = true;
        isStopped = false;
        reconnectAttempt = 0;
        const failure = await establishConnection({
          initial: !alreadyStarted || config.probeBeforeInitialConnect === true,
          attempt: 0,
        });
        // Explicit callers may own fallback or cleanup on a constructor throw.
        // Automatic reconnect has already published the failure to its observers.
        if (failure) throw failure.error;
      };

      const promise = run();
      startInFlight = promise;
      try {
        await promise;
      } finally {
        if (startInFlight === promise) {
          startInFlight = null;
        }
      }
    },
    async stop(): Promise<void> {
      if (isStopped) return;
      isStopped = true;
      startInFlight = null;
      clearRetryTimer();
      publish({
        ...state,
        phase: 'shutting_down',
        reason: 'intentional_shutdown',
        nextRetryAt: null,
      });
      await cleanupTransport({ intentional: true });
    },
    reportProbeResult,
    verifyOnlineTransport,
    captureProbeReportScope,
    isWaitingOnAnnouncedRetry(): boolean {
      return retryTimer?.announced === true && state.phase === 'offline' && state.nextRetryAt !== null && state.nextRetryAt > Date.now();
    },
    resetRetryBackoff(): void {
      if (isStopped || state.phase !== 'online') return;
      reconnectAttempt = 0;
      if (state.attempt !== 0) publish({ ...state, attempt: 0 });
    },
    getState(): ManagedConnectionState {
      return state;
    },
  };
}
