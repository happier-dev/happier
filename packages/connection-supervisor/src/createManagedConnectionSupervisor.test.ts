import { describe, expect, it, vi } from 'vitest';

import {
  createManagedConnectionSupervisor,
  DEFAULT_MANAGED_CONNECTION_POLICY,
  type ManagedConnectionTransport,
  type ReadinessProbeResult,
} from './index';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createTransportHarness(options?: Readonly<{
  autoConnectOnCall?: boolean;
  initiallyConnected?: boolean;
}>) {
  const onConnectedListeners = new Set<() => void>();
  const onDisconnectedListeners = new Set<(event: { intentional?: boolean; reason?: string | null; error?: unknown }) => void>();
  const onErrorListeners = new Set<(error: unknown) => void>();
  let connected = options?.initiallyConnected ?? false;
  const autoConnectOnCall = options?.autoConnectOnCall ?? true;

  const transport: ManagedConnectionTransport = {
    connect: vi.fn(async () => {
      if (!autoConnectOnCall) {
        return;
      }
      connected = true;
      for (const listener of onConnectedListeners) listener();
    }),
    disconnect: vi.fn(async (params?: { intentional?: boolean }) => {
      connected = false;
      for (const listener of onDisconnectedListeners) {
        listener({ intentional: params?.intentional === true, reason: params?.intentional === true ? 'manual' : 'disconnect' });
      }
    }),
    destroy: vi.fn(async () => {
      connected = false;
    }),
    isConnected: () => connected,
    onConnected: (listener) => {
      onConnectedListeners.add(listener);
      return () => onConnectedListeners.delete(listener);
    },
    onDisconnected: (listener) => {
      onDisconnectedListeners.add(listener);
      return () => onDisconnectedListeners.delete(listener);
    },
    onError: (listener) => {
      onErrorListeners.add(listener);
      return () => onErrorListeners.delete(listener);
    },
  };

  return {
    transport,
    emitConnected() {
      connected = true;
      for (const listener of onConnectedListeners) listener();
    },
    emitDisconnect(event: { intentional?: boolean; reason?: string | null; error?: unknown } = {}) {
      connected = false;
      for (const listener of onDisconnectedListeners) listener(event);
    },
    emitError(error: unknown) {
      for (const listener of onErrorListeners) listener(error);
    },
  };
}

async function flushAsyncCleanup(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('createManagedConnectionSupervisor', () => {
  it('waits for a recoverable refusal to clear before opening its transport', async () => {
    vi.useFakeTimers();
    const { transport } = createTransportHarness();
    let repaired = false;
    const failure = { code: 'client_certificate_unavailable', reason: 'missing', retryable: true } as const;
    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      probeBeforeInitialConnect: true,
      probeReadiness: async () => repaired ? { status: 'ready' } : { status: 'server_unreachable', failure },
      createTransport: () => transport,
    });
    try {
      await supervisor.start();
      expect(supervisor.getState()).toMatchObject({ phase: 'offline', nextRetryAt: expect.any(Number), failure });
      expect(transport.isConnected()).toBe(false);
      repaired = true;
      await vi.runOnlyPendingTimersAsync();
      expect(supervisor.getState().phase).toBe('online');
      expect(transport.isConnected()).toBe(true);
      expect(supervisor.getState()).not.toHaveProperty('failure');
    } finally {
      await supervisor.stop();
      vi.useRealTimers();
    }
  });

  it.each(['initial', 'retry'] as const)('settles a non-retryable %s probe failure without another poll and permits explicit recovery', async (phase) => {
    vi.useFakeTimers();
    const harness = createTransportHarness();
    let refuse = phase === 'initial';
    const probe = vi.fn(async (): Promise<ReadinessProbeResult> => {
      if (refuse) throw Object.assign(new Error('Credential request redirect refused'), {
        code: 'credential_request_redirect_refused', retryable: false, status: 307,
        request: { body: 'private-body-not-for-state' },
      });
      return { status: 'ready' };
    });
    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY, probeBeforeInitialConnect: true,
      createTransport: () => harness.transport, probeReadiness: probe,
      jitterRatio: 0,
    });
    try {
      await supervisor.start();
      if (phase === 'retry') {
        refuse = true;
        harness.emitDisconnect();
        await flushAsyncCleanup();
        await vi.runOnlyPendingTimersAsync();
      }
      const probesAtRefusal = probe.mock.calls.length;
      expect(supervisor.getState()).toMatchObject({
        phase: 'offline', nextRetryAt: null,
        failure: { code: 'credential_request_redirect_refused', retryable: false, status: 307 },
      });
      expect(JSON.stringify(supervisor.getState())).not.toContain('private-body-not-for-state');
      expect(vi.getTimerCount()).toBe(0);
      harness.emitDisconnect();
      await flushAsyncCleanup();
      expect(vi.getTimerCount()).toBe(0);
      await vi.runOnlyPendingTimersAsync();
      expect(probe).toHaveBeenCalledTimes(probesAtRefusal);
      refuse = false;
      await supervisor.start();
      expect(supervisor.getState().phase).toBe('online');
      expect(supervisor.getState()).not.toHaveProperty('failure');
    } finally {
      await supervisor.stop();
      vi.useRealTimers();
    }
  });

  it.each(['plain failure', 'typed refusal', 'concurrent Stop'] as const)(
    'settles a thrown transport factory and allows explicit recovery (%s)', async scenario => {
      vi.useFakeTimers();
      const { transport } = createTransportHarness();
      const refusal = { code: 'credential_request_redirect_refused', retryable: false, status: 307 } as const;
      const error = new Error('test transport constructor failed');
      if (scenario === 'typed refusal') Object.assign(error, refusal);
      const createTransport = vi.fn(() => transport).mockImplementationOnce(() => { throw error; });
      const supervisor = createManagedConnectionSupervisor({
        ...DEFAULT_MANAGED_CONNECTION_POLICY,
        createTransport,
        probeReadiness: async () => ({ status: 'ready' }),
      });
      try {
        const start = supervisor.start();
        const stopped = scenario === 'concurrent Stop' ? supervisor.stop() : undefined;
        await expect(start).rejects.toBe(error);
        if (stopped) {
          await stopped;
          expect(supervisor.getState()).toMatchObject({ phase: 'shutting_down', nextRetryAt: null });
          expect(supervisor.getState()).not.toHaveProperty('failure');
        } else {
          expect(supervisor.getState()).toMatchObject({
            phase: 'offline', nextRetryAt: null,
            failure: scenario === 'typed refusal' ? refusal : { code: 'action_failed', retryable: false },
          });
          expect(supervisor.getState().lastErrorMessage).not.toContain(error.message);
        }
        await vi.runOnlyPendingTimersAsync();
        expect(createTransport).toHaveBeenCalledTimes(1);
        await supervisor.start();
        expect(supervisor.getState().phase).toBe('online');
        expect(supervisor.getState()).not.toHaveProperty('failure');
      } finally {
        await supervisor.stop();
        vi.useRealTimers();
      }
    });

  it('resets backoff on explicit transport success without cancelling an offline retry', async () => {
    vi.useFakeTimers();
    const harness = createTransportHarness();
    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness: async () => ({ status: 'ready' }),
      jitterRatio: 0,
    });
    try {
      await supervisor.start();
      harness.emitDisconnect();
      await flushAsyncCleanup();
      await vi.advanceTimersByTimeAsync(250);
      harness.emitDisconnect();
      await flushAsyncCleanup();
      const retry = supervisor.getState();
      expect(retry).toMatchObject({ phase: 'offline', attempt: 2 });
      expect(retry.nextRetryAt! - Date.now()).toBe(2_000);
      supervisor.resetRetryBackoff?.();
      expect(supervisor.getState()).toBe(retry);
      await vi.advanceTimersByTimeAsync(2_000);
      supervisor.resetRetryBackoff?.();
      expect(supervisor.getState()).toMatchObject({ phase: 'online', attempt: 0 });
      harness.emitDisconnect();
      await flushAsyncCleanup();
      expect(supervisor.getState().nextRetryAt! - Date.now()).toBe(250);
    } finally {
      await supervisor.stop();
      vi.useRealTimers();
    }
  });

  it('dedupes concurrent start() calls while the initial readiness probe is in flight', async () => {
    const harness = createTransportHarness();
    const probeDeferred = createDeferred<ReadinessProbeResult>();
    const probeReadiness = vi.fn(() => probeDeferred.promise);
    const phases: string[] = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      probeBeforeInitialConnect: true,
      onStateChange: (state) => phases.push(state.phase),
      initialFastRetryDelayMs: 1,
      backoffMinMs: 5,
      backoffMaxMs: 5,
      jitterRatio: 0,
    });

    const p1 = supervisor.start();
    const p2 = supervisor.start();

    expect(supervisor.getState()).toMatchObject({ phase: 'connecting', nextRetryAt: null });
    expect(probeReadiness).toHaveBeenCalledTimes(1);
    expect(harness.transport.connect).toHaveBeenCalledTimes(0);

    probeDeferred.resolve({ status: 'ready' });
    await Promise.all([p1, p2]);

    expect(harness.transport.connect).toHaveBeenCalledTimes(1);
    expect(phases).toEqual(['connecting', 'online']);
  });

  it('reports retry probes as connecting and clears progress when stopped during a probe', async () => {
    vi.useFakeTimers();
    try {
      const harness = createTransportHarness();
      const probe = createDeferred<ReadinessProbeResult>();
      const supervisor = createManagedConnectionSupervisor({
        ...DEFAULT_MANAGED_CONNECTION_POLICY,
        createTransport: () => harness.transport,
        probeReadiness: () => probe.promise,
        initialFastRetryDelayMs: 250,
      });
      await supervisor.start();
      harness.emitDisconnect();
      await flushAsyncCleanup();
      expect(supervisor.getState()).toMatchObject({ phase: 'offline', nextRetryAt: expect.any(Number) });

      await vi.advanceTimersByTimeAsync(250);
      expect(supervisor.getState()).toMatchObject({ phase: 'connecting', nextRetryAt: null });

      await supervisor.stop();
      probe.resolve({ status: 'ready' });
      await flushAsyncCleanup();
      expect(supervisor.getState().phase).toBe('shutting_down');
      expect(harness.transport.isConnected()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('can probe before the initial transport connect', async () => {
    vi.useFakeTimers();
    const harness = createTransportHarness();
    const probeReadiness = vi
      .fn<() => Promise<ReadinessProbeResult>>()
      .mockResolvedValueOnce({ status: 'server_unreachable', errorMessage: 'down' })
      .mockResolvedValueOnce({ status: 'ready' });
    const phases: Array<{ phase: string; reason: string | null; attempt: number }> = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      probeBeforeInitialConnect: true,
      onStateChange: (state) => {
        phases.push({ phase: state.phase, reason: state.reason, attempt: state.attempt });
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 5,
      backoffMaxMs: 5,
      jitterRatio: 0,
    });

    await supervisor.start();

    expect(harness.transport.connect).toHaveBeenCalledTimes(0);
    expect(phases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: 'offline', reason: 'server_unreachable', attempt: 1 }),
      ]),
    );

    await vi.advanceTimersByTimeAsync(5);

    expect(probeReadiness).toHaveBeenCalled();
    expect(harness.transport.connect).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('preserves a scheduled reconnect when start() repeatedly ensures supervision is active', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);

    try {
      const firstTransport = createTransportHarness();
      const secondTransport = createTransportHarness();
      const transports = [firstTransport, secondTransport];
      const createTransport = vi.fn(() => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      });
      const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });

      const supervisor = createManagedConnectionSupervisor({
        ...DEFAULT_MANAGED_CONNECTION_POLICY,
        createTransport,
        probeReadiness,
        maxFastRetries: 0,
        backoffMinMs: 1_000,
        backoffMaxMs: 1_000,
        jitterRatio: 0,
      });

      await supervisor.start();
      firstTransport.emitDisconnect({ reason: 'transport closed' });
      await flushAsyncCleanup();

      const scheduledState = supervisor.getState();
      expect(scheduledState).toEqual(expect.objectContaining({
        phase: 'offline',
        attempt: 1,
        nextRetryAt: 11_000,
      }));

      await Promise.all([
        supervisor.start(),
        supervisor.start(),
        supervisor.start(),
      ]);

      expect(supervisor.getState()).toEqual(scheduledState);
      expect(createTransport).toHaveBeenCalledTimes(1);
      expect(secondTransport.transport.connect).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(999);

      expect(probeReadiness).not.toHaveBeenCalled();
      expect(createTransport).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);

      expect(probeReadiness).toHaveBeenCalledTimes(1);
      expect(createTransport).toHaveBeenCalledTimes(2);
      expect(secondTransport.transport.connect).toHaveBeenCalledTimes(1);
      expect(supervisor.getState()).toEqual(expect.objectContaining({
        phase: 'online',
        attempt: 1,
        nextRetryAt: null,
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('restarts an already-started supervisor when it is offline without a scheduled retry', async () => {
    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];
    const createTransport = vi.fn(() => {
      const next = transports.shift();
      if (!next) throw new Error('missing transport');
      return next.transport;
    });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport,
      probeReadiness: async () => ({ status: 'ready' }),
    });

    await supervisor.start();
    firstTransport.emitDisconnect({ intentional: true, reason: 'manual' });
    await flushAsyncCleanup();

    expect(supervisor.getState()).toEqual(expect.objectContaining({
      phase: 'offline',
      attempt: 1,
      nextRetryAt: null,
    }));

    await supervisor.start();

    expect(createTransport).toHaveBeenCalledTimes(2);
    expect(secondTransport.transport.connect).toHaveBeenCalledTimes(1);
    expect(supervisor.getState()).toEqual(expect.objectContaining({
      phase: 'online',
      attempt: 0,
      nextRetryAt: null,
    }));
  });

  it('treats transport.connect() throws as a retryable connectivity failure', async () => {
    vi.useFakeTimers();
    const harness = createTransportHarness({ autoConnectOnCall: false });
    (harness.transport.connect as unknown as { mockImplementation: (fn: any) => void }).mockImplementation(async () => {
      throw new Error('boom');
    });

    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });
    const states: Array<{ phase: string; attempt: number }> = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      onStateChange: (state) => {
        states.push({ phase: state.phase, attempt: state.attempt });
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 5,
      backoffMaxMs: 5,
      jitterRatio: 0,
    });

    await expect(supervisor.start()).resolves.toBeUndefined();

    expect(states).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: 'connecting', attempt: 0 }),
        expect.objectContaining({ phase: 'offline', attempt: 1 }),
      ]),
    );

    vi.useRealTimers();
  });

  it('cleans up the live transport before transitioning to auth_failed from an externally reported probe result', async () => {
    vi.useFakeTimers();
    const harness = createTransportHarness();
    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });
    const onAuthFailed = vi.fn();

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      onAuthFailed,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    const probeReportScope = supervisor.captureProbeReportScope();
    supervisor.reportProbeResult?.({ status: 'auth_failed', statusCode: 401, errorMessage: 'expired token' }, probeReportScope);
    await flushAsyncCleanup();
    await vi.advanceTimersByTimeAsync(25);

    expect(supervisor.getState()).toEqual(
      expect.objectContaining({
        phase: 'auth_failed',
        reason: 'auth_invalid',
        lastErrorMessage: 'expired token',
      }),
    );
    expect(onAuthFailed).toHaveBeenCalledTimes(1);
    expect(probeReadiness).toHaveBeenCalledTimes(0);
    expect(harness.transport.disconnect).toHaveBeenCalledWith({ intentional: true });
    expect(harness.transport.destroy).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('cleans up the live transport before scheduling reconnect for externally reported retryable probe results', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];
    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    const probeReportScope = supervisor.captureProbeReportScope();
    supervisor.reportProbeResult?.({ status: 'retry_later', retryAfterMs: 50, errorMessage: 'busy' }, probeReportScope);
    await flushAsyncCleanup();

    expect(supervisor.getState()).toEqual(
      expect.objectContaining({
        phase: 'offline',
        reason: 'probe_failed',
        nextRetryAt: 50,
        lastErrorMessage: 'busy',
      }),
    );
    expect(firstTransport.transport.disconnect).toHaveBeenCalledWith({ intentional: true });
    expect(firstTransport.transport.destroy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(50);

    expect(probeReadiness).toHaveBeenCalledTimes(1);
    expect(secondTransport.transport.connect).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('transitions from offline to auth_failed when auth is externally reported', async () => {
    vi.useFakeTimers();
    const harness = createTransportHarness();
    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });
    const onAuthFailed = vi.fn();

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      onAuthFailed,
      initialFastRetryDelayMs: 10,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    harness.emitDisconnect({ reason: 'transport closed' });
    expect(supervisor.getState()).toEqual(expect.objectContaining({ phase: 'offline', attempt: 1 }));

    const probeReportScope = supervisor.captureProbeReportScope();
    supervisor.reportProbeResult?.({ status: 'auth_failed', statusCode: 401, errorMessage: 'expired token' }, probeReportScope);
    await flushAsyncCleanup();

    expect(supervisor.getState()).toEqual(
      expect.objectContaining({
        phase: 'auth_failed',
        reason: 'auth_invalid',
        nextRetryAt: null,
        lastErrorMessage: 'expired token',
      }),
    );
    expect(onAuthFailed).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(25);
    expect(probeReadiness).toHaveBeenCalledTimes(0);

    vi.useRealTimers();
  });

  it('refreshes offline retry scheduling from externally reported retry_later results', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];
    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      initialFastRetryDelayMs: 10,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    firstTransport.emitDisconnect({ reason: 'transport closed' });

    vi.setSystemTime(5);
    const probeReportScope = supervisor.captureProbeReportScope();
    supervisor.reportProbeResult?.({ status: 'retry_later', retryAfterMs: 50, errorMessage: 'busy' }, probeReportScope);
    await flushAsyncCleanup();

    expect(supervisor.getState()).toEqual(
      expect.objectContaining({
        phase: 'offline',
        reason: 'probe_failed',
        attempt: 2,
        nextRetryAt: 55,
        lastErrorMessage: 'busy',
      }),
    );

    await vi.advanceTimersByTimeAsync(49);
    expect(probeReadiness).toHaveBeenCalledTimes(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(probeReadiness).toHaveBeenCalledTimes(1);
    expect(secondTransport.transport.connect).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('refreshes offline retry scheduling from externally reported server_unreachable results', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];
    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      initialFastRetryDelayMs: 10,
      maxFastRetries: 0,
      backoffMinMs: 25,
      backoffMaxMs: 25,
      jitterRatio: 0,
    });

    await supervisor.start();
    firstTransport.emitDisconnect({ reason: 'transport closed' });

    vi.setSystemTime(5);
    const probeReportScope = supervisor.captureProbeReportScope();
    supervisor.reportProbeResult?.({ status: 'server_unreachable', errorMessage: 'network down' }, probeReportScope);
    await flushAsyncCleanup();

    expect(supervisor.getState()).toEqual(
      expect.objectContaining({
        phase: 'offline',
        reason: 'server_unreachable',
        attempt: 2,
        nextRetryAt: 30,
        lastErrorMessage: 'network down',
      }),
    );

    await vi.advanceTimersByTimeAsync(24);
    expect(probeReadiness).toHaveBeenCalledTimes(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(probeReadiness).toHaveBeenCalledTimes(1);
    expect(secondTransport.transport.connect).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('ignores stale externally reported retryable probe results after auth_failed', async () => {
    vi.useFakeTimers();
    const harness = createTransportHarness();
    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });
    const onAuthFailed = vi.fn();

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      onAuthFailed,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    const probeReportScope = supervisor.captureProbeReportScope();
    supervisor.reportProbeResult?.({ status: 'auth_failed', statusCode: 401, errorMessage: 'expired token' }, probeReportScope);
    await flushAsyncCleanup();
    supervisor.reportProbeResult?.({ status: 'retry_later', retryAfterMs: 50, errorMessage: 'busy' }, probeReportScope);
    await flushAsyncCleanup();

    expect(supervisor.getState()).toEqual(
      expect.objectContaining({
        phase: 'auth_failed',
        reason: 'auth_invalid',
        nextRetryAt: null,
        lastErrorMessage: 'expired token',
      }),
    );
    expect(onAuthFailed).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);
    expect(probeReadiness).toHaveBeenCalledTimes(0);

    vi.useRealTimers();
  });

  it('classifies transport connect failures when a caller provides a probe-result classifier', async () => {
    const harness = createTransportHarness({ autoConnectOnCall: false });
    (harness.transport.connect as unknown as { mockImplementation: (fn: () => Promise<void>) => void }).mockImplementation(async () => {
      throw new Error('unauthorized');
    });
    const onAuthFailed = vi.fn();

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness: async () => ({ status: 'ready' }),
      classifyTransportErrorToProbeResult: (error) =>
        error instanceof Error && error.message === 'unauthorized'
          ? { status: 'auth_failed', statusCode: 401, errorMessage: error.message }
          : null,
      onAuthFailed,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();

    expect(supervisor.getState()).toEqual(
      expect.objectContaining({
        phase: 'auth_failed',
        reason: 'auth_invalid',
        lastErrorMessage: 'unauthorized',
      }),
    );
    expect(onAuthFailed).toHaveBeenCalledWith({
      state: expect.objectContaining({ phase: 'auth_failed' }),
      probe: { status: 'auth_failed', statusCode: 401, errorMessage: 'unauthorized' },
    });
  });

  it('does not use fast retry delays when maxFastRetries is 0 for connect failures', async () => {
    vi.useFakeTimers();

    const first = createTransportHarness({ autoConnectOnCall: false });
    (first.transport.connect as unknown as { mockImplementation: (fn: () => Promise<void>) => void }).mockImplementation(async () => {
      throw new Error('boom');
    });
    const second = createTransportHarness();
    const transports = [first, second];

    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      maxFastRetries: 0,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await expect(supervisor.start()).resolves.toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    expect(probeReadiness).toHaveBeenCalledTimes(0);

    await vi.advanceTimersByTimeAsync(9);
    expect(probeReadiness).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('connects immediately and publishes online state', async () => {
    const harness = createTransportHarness();
    const states: string[] = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness: async (): Promise<ReadinessProbeResult> => ({ status: 'ready' }),
      onStateChange: (state) => {
        states.push(`${state.phase}:${state.reason ?? 'none'}`);
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 5,
      backoffMaxMs: 20,
      jitterRatio: 0,
    });

    await supervisor.start();

    expect(states).toContain('connecting:initial_connect');
    expect(states).toContain('online:initial_connect');
  });

  it('publishes online when connect resolves for an already-connected transport without a new event', async () => {
    const harness = createTransportHarness({
      autoConnectOnCall: false,
      initiallyConnected: true,
    });
    const states: string[] = [];
    const onConnected = vi.fn();

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness: async (): Promise<ReadinessProbeResult> => ({ status: 'ready' }),
      onStateChange: (state) => {
        states.push(`${state.phase}:${state.reason ?? 'none'}`);
      },
      onConnected,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 5,
      backoffMaxMs: 20,
      jitterRatio: 0,
    });

    await supervisor.start();

    expect(states).toContain('connecting:initial_connect');
    expect(states).toContain('online:initial_connect');
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it('does one fast retry before entering managed retry mode', async () => {
    vi.useFakeTimers();
    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness();
    const thirdTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport, thirdTransport];
    const probeReadiness = vi
      .fn<() => Promise<ReadinessProbeResult>>()
      .mockResolvedValueOnce({ status: 'ready' })
      .mockResolvedValueOnce({ status: 'ready' });
    const states: Array<{ phase: string; attempt: number }> = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      onStateChange: (state) => {
        states.push({ phase: state.phase, attempt: state.attempt });
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    firstTransport.emitDisconnect({ reason: 'transport closed' });
    await vi.advanceTimersByTimeAsync(1);
    secondTransport.emitDisconnect({ reason: 'transport closed' });
    await vi.advanceTimersByTimeAsync(10);

    expect(probeReadiness).toHaveBeenCalledTimes(2);
    expect(states).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: 'offline', attempt: 1 }),
        expect.objectContaining({ phase: 'offline', attempt: 2 }),
        expect.objectContaining({ phase: 'online', attempt: 2 }),
      ]),
    );

    vi.useRealTimers();
  });

  it('transitions to auth_failed and stops retrying when readiness probe rejects auth', async () => {
    vi.useFakeTimers();
    const harness = createTransportHarness();
    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'auth_failed', statusCode: 401 });
    const states: string[] = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      onStateChange: (state) => {
        states.push(state.phase);
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    harness.emitDisconnect({ reason: 'transport closed' });
    await vi.advanceTimersByTimeAsync(25);

    expect(states).toContain('auth_failed');
    expect(probeReadiness).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('retries from auth_failed when start is called again', async () => {
    vi.useFakeTimers();
    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];
    const probeReadiness = vi
      .fn<() => Promise<ReadinessProbeResult>>()
      .mockResolvedValueOnce({ status: 'auth_failed', statusCode: 401 })
      .mockResolvedValueOnce({ status: 'ready' });
    const states: Array<{ phase: string; attempt: number }> = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      onStateChange: (state) => {
        states.push({ phase: state.phase, attempt: state.attempt });
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    firstTransport.emitDisconnect({ reason: 'transport closed' });
    await vi.advanceTimersByTimeAsync(25);

    expect(states).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'auth_failed', attempt: 1 })]));

    await supervisor.start();

    expect(probeReadiness).toHaveBeenCalledTimes(1);
    expect(secondTransport.transport.connect).toHaveBeenCalledTimes(1);
    expect(states).toEqual(expect.arrayContaining([expect.objectContaining({ phase: 'online', attempt: 0 })]));

    vi.useRealTimers();
  });

  it('increases retry attempts when readiness probes keep reporting server_unreachable', async () => {
    vi.useFakeTimers();
    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];
    const probeReadiness = vi
      .fn<() => Promise<ReadinessProbeResult>>()
      .mockResolvedValueOnce({ status: 'server_unreachable', errorMessage: 'offline-1' })
      .mockResolvedValueOnce({ status: 'server_unreachable', errorMessage: 'offline-2' })
      .mockResolvedValueOnce({ status: 'ready' });
    const states: Array<{ phase: string; attempt: number; nextRetryAt: number | null; lastErrorMessage: string | null }> = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      onStateChange: (state) => {
        states.push({
          phase: state.phase,
          attempt: state.attempt,
          nextRetryAt: state.nextRetryAt,
          lastErrorMessage: state.lastErrorMessage,
        });
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 20,
      jitterRatio: 0,
    });

    await supervisor.start();
    firstTransport.emitDisconnect({ reason: 'transport closed' });
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(20);
    await vi.advanceTimersByTimeAsync(20);

    expect(probeReadiness).toHaveBeenCalledTimes(3);
    expect(states).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: 'offline', attempt: 2, lastErrorMessage: 'offline-1' }),
        expect.objectContaining({ phase: 'offline', attempt: 3, lastErrorMessage: 'offline-2' }),
        expect.objectContaining({ phase: 'online', attempt: 3 }),
      ]),
    );

    vi.useRealTimers();
  });

  it('retries when connect_error happens before a transport ever reaches connected state', async () => {
    vi.useFakeTimers();
    const firstTransport = createTransportHarness({ autoConnectOnCall: false });
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];
    const probeReadiness = vi
      .fn<() => Promise<ReadinessProbeResult>>()
      .mockResolvedValueOnce({ status: 'ready' });
    const states: Array<{ phase: string; attempt: number; lastErrorMessage: string | null }> = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      onStateChange: (state) => {
        states.push({
          phase: state.phase,
          attempt: state.attempt,
          lastErrorMessage: state.lastErrorMessage,
        });
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    firstTransport.emitError(new Error('handshake failed'));
    await vi.advanceTimersByTimeAsync(1);

    expect(probeReadiness).toHaveBeenCalledTimes(1);
    expect(secondTransport.transport.connect).toHaveBeenCalledTimes(1);
    expect(states).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: 'offline', attempt: 1, lastErrorMessage: 'handshake failed' }),
        expect.objectContaining({ phase: 'online', attempt: 1 }),
      ]),
    );

    vi.useRealTimers();
  });

  it('increments retry attempts when a transport disconnects while still connecting', async () => {
    vi.useFakeTimers();

    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness({ autoConnectOnCall: false });
    const thirdTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport, thirdTransport];

    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });
    const states: Array<{ phase: string; attempt: number }> = [];

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      onStateChange: (state) => {
        states.push({ phase: state.phase, attempt: state.attempt });
      },
      maxFastRetries: 3,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();

    firstTransport.emitDisconnect({ reason: 'transport closed' });
    await vi.advanceTimersByTimeAsync(1);

    expect(secondTransport.transport.connect).toHaveBeenCalledTimes(1);

    secondTransport.emitDisconnect({ reason: 'transport closed' });

    const lastOffline = states.filter((s) => s.phase === 'offline').at(-1) ?? null;
    expect(lastOffline).toEqual(expect.objectContaining({ attempt: 2 }));

    await vi.advanceTimersByTimeAsync(1);

    expect(probeReadiness).toHaveBeenCalledTimes(2);
    expect(thirdTransport.transport.connect).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });

  it('cancels a scheduled reconnect if the transport becomes connected after a connect_error', async () => {
    vi.useFakeTimers();

    const firstTransport = createTransportHarness({ autoConnectOnCall: false });
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];
    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });

    const createTransport = vi.fn(() => {
      const next = transports.shift();
      if (!next) throw new Error('missing transport');
      return next.transport;
    });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport,
      probeReadiness,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();

    expect(createTransport).toHaveBeenCalledTimes(1);
    firstTransport.emitError(new Error('handshake failed'));
    firstTransport.emitConnected();

    await vi.advanceTimersByTimeAsync(5);

    expect(probeReadiness).toHaveBeenCalledTimes(0);
    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(secondTransport.transport.connect).toHaveBeenCalledTimes(0);

    vi.useRealTimers();
  });

  it('preserves an in-flight reconnect probe when start() ensures supervision is active', async () => {
    vi.useFakeTimers();

    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];

    const probeDeferred = createDeferred<ReadinessProbeResult>();
    const probeReadiness = vi
      .fn<() => Promise<ReadinessProbeResult>>()
      .mockImplementationOnce(() => probeDeferred.promise)
      .mockResolvedValue({ status: 'ready' });

    const createTransport = vi.fn(() => {
      const next = transports.shift();
      if (!next) throw new Error('missing transport');
      return next.transport;
    });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport,
      probeReadiness,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();

    expect(createTransport).toHaveBeenCalledTimes(1);
    firstTransport.emitDisconnect({ reason: 'transport closed' });
    await vi.advanceTimersByTimeAsync(1);

    expect(probeReadiness).toHaveBeenCalledTimes(1);
    expect(createTransport).toHaveBeenCalledTimes(1);

    const reconnectingState = supervisor.getState();
    await supervisor.start();

    expect(supervisor.getState()).toEqual(reconnectingState);
    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(secondTransport.transport.connect).not.toHaveBeenCalled();

    probeDeferred.resolve({ status: 'ready' });
    await flushAsyncCleanup();
    await vi.advanceTimersByTimeAsync(0);

    expect(createTransport).toHaveBeenCalledTimes(2);
    expect(secondTransport.transport.connect).toHaveBeenCalledTimes(1);
    expect(supervisor.getState()).toEqual(expect.objectContaining({ phase: 'online', attempt: 1 }));

    vi.useRealTimers();
  });

  it('ignores externally reported probe results from an older connection scope', async () => {
    vi.useFakeTimers();

    const firstTransport = createTransportHarness();
    const secondTransport = createTransportHarness();
    const transports = [firstTransport, secondTransport];
    const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>().mockResolvedValue({ status: 'ready' });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => {
        const next = transports.shift();
        if (!next) throw new Error('missing transport');
        return next.transport;
      },
      probeReadiness,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 5,
      backoffMaxMs: 5,
      jitterRatio: 0,
    });

    await supervisor.start();
    const firstScope = supervisor.captureProbeReportScope();

    firstTransport.emitDisconnect({ reason: 'transport closed' });
    await vi.advanceTimersByTimeAsync(1);
    secondTransport.emitConnected();

    expect(supervisor.getState()).toEqual(expect.objectContaining({ phase: 'online', attempt: 1 }));

    supervisor.reportProbeResult?.({ status: 'auth_failed', statusCode: 401, errorMessage: 'expired token' }, firstScope);
    await flushAsyncCleanup();

    expect(supervisor.getState()).toEqual(expect.objectContaining({ phase: 'online', attempt: 1, lastErrorMessage: null }));

    vi.useRealTimers();
  });

  it('clamps retryAfterMs=0 to avoid a tight retry loop', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const harness = createTransportHarness();
    const states: Array<{ phase: string; nextRetryAt: number | null }> = [];

    const probeReadiness = vi
      .fn<() => Promise<ReadinessProbeResult>>()
      .mockResolvedValueOnce({ status: 'retry_later', retryAfterMs: 0, errorMessage: 'busy' })
      .mockResolvedValueOnce({ status: 'ready' });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      probeBeforeInitialConnect: true,
      onStateChange: (state) => {
        states.push({ phase: state.phase, nextRetryAt: state.nextRetryAt });
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();

    const offlineState = states.findLast((s) => s.phase === 'offline') ?? null;
    expect(offlineState?.nextRetryAt ?? 0).toBeGreaterThanOrEqual(1);

    await vi.advanceTimersByTimeAsync(0);
    expect(probeReadiness).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(probeReadiness).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });

  it('ignores non-finite retryAfterMs values for retry_later probes to avoid immediate retry loops', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const harness = createTransportHarness();
    const states: Array<{ phase: string; nextRetryAt: number | null }> = [];

    const probeReadiness = vi
      .fn<() => Promise<ReadinessProbeResult>>()
      .mockResolvedValueOnce({ status: 'retry_later', retryAfterMs: Number.NaN, errorMessage: 'busy' })
      .mockResolvedValueOnce({ status: 'ready' });

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      probeBeforeInitialConnect: true,
      onStateChange: (state) => {
        states.push({ phase: state.phase, nextRetryAt: state.nextRetryAt });
      },
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();

    const offlineState = states.findLast((s) => s.phase === 'offline') ?? null;
    expect(offlineState?.nextRetryAt).toBe(10);

    await vi.advanceTimersByTimeAsync(9);
    expect(probeReadiness).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(probeReadiness).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });

  describe('server maintenance (retry_later with Retry-After)', () => {
    async function runDisconnectThenProbes(probes: ReadonlyArray<ReadinessProbeResult>) {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      const transports = [createTransportHarness(), createTransportHarness(), createTransportHarness()];
      const remaining = [...transports];
      const probeReadiness = vi.fn<() => Promise<ReadinessProbeResult>>();
      for (const probe of probes) probeReadiness.mockResolvedValueOnce(probe);
      probeReadiness.mockResolvedValue({ status: 'ready' });
      const supervisor = createManagedConnectionSupervisor({
        ...DEFAULT_MANAGED_CONNECTION_POLICY,
        jitterRatio: 0,
        createTransport: () => {
          const next = remaining.shift();
          if (!next) throw new Error('missing transport');
          return next.transport;
        },
        probeReadiness,
      });
      await supervisor.start();
      return { supervisor, transports, probeReadiness };
    }

    it.each([false, true])('reconnects when the announced maintenance window ends, then restores the fast first retry (temporary failure: %s)', async (temporaryFailure) => {
      const { supervisor, transports, probeReadiness } = await runDisconnectThenProbes([
        { status: 'retry_later', retryAfterMs: 2_000, reason: 'server_restarting' },
        { status: 'retry_later', retryAfterMs: 2_000, reason: 'server_restarting' },
        { status: 'retry_later', retryAfterMs: 2_000, reason: 'server_restarting' },
        ...(temporaryFailure ? [{ status: 'server_unreachable' } as const] : []),
        { status: 'ready' },
      ]);
      try {
        transports[0]!.emitDisconnect({ reason: 'transport close' });
        await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.initialFastRetryDelayMs);
        // Probe 1 hits maintenance. Every later attempt follows the announced window, not the 1s, 2s, 4s... ladder.
        expect(probeReadiness).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1_999);
        expect(probeReadiness).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(probeReadiness).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(probeReadiness).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(probeReadiness).toHaveBeenCalledTimes(4);
        if (temporaryFailure) {
          expect(supervisor.getState().phase).toBe('offline');
          await vi.advanceTimersByTimeAsync(supervisor.getState().nextRetryAt! - Date.now());
        }
        expect(supervisor.getState().phase).toBe('online');

        // The maintenance wait is not evidence of an unhealthy server: the next drop starts from the fast retry.
        transports[1]!.emitDisconnect({ reason: 'transport close' });
        await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.initialFastRetryDelayMs);
        expect(probeReadiness).toHaveBeenCalledTimes(temporaryFailure ? 6 : 5);
        expect(supervisor.getState().phase).toBe('online');
      } finally {
        await supervisor.stop();
        vi.useRealTimers();
      }
    });

    it('keeps escalating across reconnects when the failures were not announced maintenance', async () => {
      const { supervisor, transports, probeReadiness } = await runDisconnectThenProbes([
        { status: 'server_unreachable' },
        { status: 'server_unreachable' },
        { status: 'ready' },
      ]);
      try {
        transports[0]!.emitDisconnect({ reason: 'transport close' });
        await vi.advanceTimersByTimeAsync(250);
        await vi.advanceTimersByTimeAsync(2_000);
        await vi.advanceTimersByTimeAsync(4_000);
        expect(probeReadiness).toHaveBeenCalledTimes(3);
        expect(supervisor.getState().phase).toBe('online');

        // Unchanged contract: backoff history survives a reconnect unless the wait was server-announced.
        transports[1]!.emitDisconnect({ reason: 'transport close' });
        await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.initialFastRetryDelayMs);
        expect(probeReadiness).toHaveBeenCalledTimes(3);
        expect(supervisor.getState().nextRetryAt! - Date.now()).toBeGreaterThan(1_000);
      } finally {
        await supervisor.stop();
        vi.useRealTimers();
      }
    });
  });

  describe('retry steps after a connection that had come back', () => {
    // One outage long enough to reach the longer steps, then a connection that holds for `heldMs`.
    async function reconnectAfterLongOutage(heldMs: number) {
      vi.useFakeTimers();
      let reachable = true;
      const harnesses: ReturnType<typeof createTransportHarness>[] = [];
      const supervisor = createManagedConnectionSupervisor({
        ...DEFAULT_MANAGED_CONNECTION_POLICY, jitterRatio: 0,
        createTransport: () => { const next = createTransportHarness(); harnesses.push(next); return next.transport; },
        probeReadiness: async () => reachable ? { status: 'ready' } : { status: 'server_unreachable', errorMessage: 'off' },
      });
      await supervisor.start();
      reachable = false;
      harnesses.at(-1)!.emitDisconnect();
      await vi.advanceTimersByTimeAsync(40_000);
      expect(supervisor.getState().attempt).toBeGreaterThan(4);
      reachable = true;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(supervisor.getState().phase).toBe('online');
      await vi.advanceTimersByTimeAsync(heldMs);
      return { supervisor, drop: () => harnesses.at(-1)!.emitDisconnect() };
    }

    it.each(['a dropped connection', 'a reported outage'] as const)('starts from the first step after a connection that held (%s)', async (outage) => {
      try {
        const { supervisor, drop } = await reconnectAfterLongOutage(120_000);
        if (outage === 'a dropped connection') drop();
        else supervisor.reportProbeResult?.({ status: 'server_unreachable', errorMessage: 'off' }, supervisor.captureProbeReportScope?.());
        await vi.advanceTimersByTimeAsync(0);
        expect(supervisor.getState()).toMatchObject({ phase: 'offline', attempt: 1 });
        await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.initialFastRetryDelayMs);
        expect(supervisor.getState().phase).toBe('online');
        await supervisor.stop();
      } finally { vi.useRealTimers(); }
    });

    it('keeps lengthening the pauses of a connection that drops again every second', async () => {
      vi.useFakeTimers();
      try {
        const harnesses: ReturnType<typeof createTransportHarness>[] = [];
        const supervisor = createManagedConnectionSupervisor({
          ...DEFAULT_MANAGED_CONNECTION_POLICY, jitterRatio: 0,
          createTransport: () => { const next = createTransportHarness(); harnesses.push(next); return next.transport; },
          probeReadiness: async () => ({ status: 'ready' }),
        });
        await supervisor.start();
        const pauses: number[] = [];
        for (let round = 0; round < 6; round += 1) {
          await vi.advanceTimersByTimeAsync(1_000);
          harnesses.at(-1)!.emitDisconnect();
          await vi.advanceTimersByTimeAsync(0);
          const pause = supervisor.getState().nextRetryAt! - Date.now();
          pauses.push(pause);
          await vi.advanceTimersByTimeAsync(pause);
          expect(supervisor.getState().phase).toBe('online');
        }
        expect(pauses).toEqual([250, 2_000, 4_000, 8_000, 16_000, 32_000]);
        await supervisor.stop();
      } finally { vi.useRealTimers(); }
    });
  });

  it('cancels pending retries on intentional stop', async () => {
    vi.useFakeTimers();
    const harness = createTransportHarness();
    const probeDeferred = createDeferred<ReadinessProbeResult>();
    const probeReadiness = vi.fn(() => probeDeferred.promise);

    const supervisor = createManagedConnectionSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      createTransport: () => harness.transport,
      probeReadiness,
      initialFastRetryDelayMs: 1,
      backoffMinMs: 10,
      backoffMaxMs: 10,
      jitterRatio: 0,
    });

    await supervisor.start();
    harness.emitDisconnect({ reason: 'transport closed' });
    await vi.advanceTimersByTimeAsync(1);
    await supervisor.stop();
    probeDeferred.resolve({ status: 'ready' });
    await vi.runOnlyPendingTimersAsync();

    expect(harness.transport.destroy).toHaveBeenCalled();

    vi.useRealTimers();
  });
});
