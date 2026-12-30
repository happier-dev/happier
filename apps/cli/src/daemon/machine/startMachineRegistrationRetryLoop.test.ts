import {
  createManagedEndpointSupervisor,
  DEFAULT_MANAGED_CONNECTION_POLICY,
} from '@happier-dev/connection-supervisor';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Machine, MachineMetadata } from '@/api/types';
import { MachineContentPublicKeyMismatchError } from '@/api/machine/machineRegistrationErrors';
import type { MachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createDeferred } from '@/testkit/async/deferred';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { logger } from '@/ui/logger';
import { ConfiguredHomeGatewayRefusal } from '@/server/homeClientCertificateFiles';

import {
  startMachineRegistrationRetryLoop,
  type StartMachineRegistrationRetryLoopParams,
} from './startMachineRegistrationRetryLoop';

// The registration file is a filesystem boundary, and its reads never finish under fake timers;
// keep registration and retry logic real.
vi.mock('@/daemon/machineIdentity/machineRegistrationStore', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/machineIdentity/machineRegistrationStore')>(),
  updateMachineRegistration: async (update: (current: MachineRegistration) => MachineRegistration | Promise<MachineRegistration>) => update({}),
}));

function createRetryWakeSourceHarness() {
  let ready = false;
  const probeReadiness = vi.fn(async () => ready
    ? { status: 'ready' as const }
    : { status: 'server_unreachable' as const });
  const source = createManagedEndpointSupervisor({
    ...DEFAULT_MANAGED_CONNECTION_POLICY,
    probeReadiness,
  });
  return {
    source,
    probeReadiness,
    setReady: () => {
      ready = true;
      source.invalidate();
    },
  };
}

const metadataForRegistration = {
  host: 'test-host',
  platform: 'test-platform',
  happyCliVersion: '0.0.0-test',
  homeDir: '/tmp/home',
  happyHomeDir: '/tmp/happy',
  happyLibDir: '/tmp/happy/lib',
} satisfies MachineMetadata;

function createMachine(id: string): Machine {
  return {
    id,
    encryptionKey: new Uint8Array([1, 2, 3]),
    encryptionVariant: 'legacy',
    metadata: null,
    metadataVersion: 0,
    daemonState: null,
    daemonStateVersion: 0,
  };
}

function createLoopParams(
  overrides: Partial<StartMachineRegistrationRetryLoopParams> = {},
): StartMachineRegistrationRetryLoopParams {
  let machineId = 'machine-1';
  let shuttingDown = false;
  const shutdown = createDeferred<void>();
  const params = {
    api: {
      getOrCreateMachine: vi.fn<StartMachineRegistrationRetryLoopParams['api']['getOrCreateMachine']>(),
    },
    metadataForRegistration,
    initialDaemonState: { status: 'running' },
    machineRegistrationTimeoutMs: 1_000,
    machineRegistrationRetryBaseDelayMs: 10_000,
    machineRegistrationRetryMaxDelayMs: 10_000,
    machineRegistrationRetryJitterMs: 0,
    machineRegistrationMaxAttempts: 0,
    resolvesWhenShutdownRequested: shutdown.promise,
    initialPreflightMachineRegistration: null,
    resolveMachineId: () => machineId,
    setMachineId: (resolvedMachineId: string) => {
      machineId = resolvedMachineId;
    },
    isShuttingDown: () => shuttingDown,
    onMachineRegistered: vi.fn(async () => {}),
    ...overrides,
  } satisfies StartMachineRegistrationRetryLoopParams;

  return {
    ...params,
    isShuttingDown: () => shuttingDown || params.isShuttingDown(),
    resolvesWhenShutdownRequested: params.resolvesWhenShutdownRequested,
  };
}

async function flushTimers(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe('startMachineRegistrationRetryLoop', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers once while retrying sync bootstrap after the server confirms the Machine', async () => {
    vi.useFakeTimers();
    const machine = createMachine('machine-1');
    const bootstrap = vi.fn<StartMachineRegistrationRetryLoopParams['onMachineRegistered']>()
      .mockRejectedValueOnce(createHttpStatusError(503, 'Machine sync bootstrap unavailable'))
      .mockRejectedValueOnce(createHttpStatusError(503, 'Machine sync bootstrap unavailable'))
      .mockResolvedValue(undefined);
    const params = createLoopParams({ onMachineRegistered: bootstrap });
    const registrationRequest = vi.mocked(params.api.getOrCreateMachine).mockResolvedValue(machine);

    startMachineRegistrationRetryLoop(params);
    await vi.advanceTimersByTimeAsync(20_000);

    expect(bootstrap.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ machineId: machine.id, machine }]));
    expect(registrationRequest).toHaveBeenCalledTimes(1);
  });

  it('wakes a retryable endpoint-outage registration retry when readiness returns online', async () => {
    vi.useFakeTimers();
    const retryWakeSource = createRetryWakeSourceHarness();
    await retryWakeSource.source.start();

    const params = createLoopParams({
      machineRegistrationRetryWakeSource: retryWakeSource.source,
    });
    const registrationRequest = vi.mocked(params.api.getOrCreateMachine);
    registrationRequest
      .mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }))
      .mockResolvedValueOnce(createMachine('machine-1'));

    startMachineRegistrationRetryLoop(params);

    await flushTimers();
    expect(registrationRequest).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(registrationRequest).toHaveBeenCalledTimes(1);

    retryWakeSource.setReady();
    await flushTimers();

    expect(registrationRequest).toHaveBeenCalledTimes(2);
    expect(params.onMachineRegistered).toHaveBeenCalledWith({
      machineId: 'machine-1',
      machine: expect.objectContaining({ id: 'machine-1' }),
    });
  });

  it.each([500, 503])('preserves registration backoff for HTTP %s despite healthy endpoint probes and concurrent resume calls', async (status) => {
    vi.useFakeTimers();
    const shutdown = createDeferred<void>();
    const secondAttempt = createDeferred<Machine>();
    const retryWakeSource = createManagedEndpointSupervisor({
      ...DEFAULT_MANAGED_CONNECTION_POLICY,
      // The readiness HTTP boundary succeeds while the machine HTTP boundary fails.
      probeReadiness: async () => ({ status: 'ready' }),
    });
    await retryWakeSource.start();
    const params = createLoopParams({
      machineRegistrationRetryBaseDelayMs: 300_000,
      machineRegistrationRetryMaxDelayMs: 300_000,
      resolvesWhenShutdownRequested: shutdown.promise,
      machineRegistrationRetryWakeSource: retryWakeSource,
    });
    const registrationRequest = vi.mocked(params.api.getOrCreateMachine);
    registrationRequest
      .mockRejectedValueOnce(createHttpStatusError(status, 'Machine lookup failed'))
      .mockReturnValueOnce(secondAttempt.promise)
      .mockResolvedValueOnce(createMachine('machine-1'));
    const handle = startMachineRegistrationRetryLoop(params);
    try {
      await flushTimers();
      retryWakeSource.invalidate();
      handle.resume();
      handle.resume();
      await vi.advanceTimersByTimeAsync(299_999);
      expect(registrationRequest).toHaveBeenCalledTimes(1);
      expect(params.onMachineRegistered).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(registrationRequest).toHaveBeenCalledTimes(2);
      retryWakeSource.invalidate();
      handle.resume();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(registrationRequest).toHaveBeenCalledTimes(2);

      secondAttempt.reject(createHttpStatusError(status, 'Machine lookup still failed'));
      await flushTimers();
      retryWakeSource.invalidate();
      await vi.advanceTimersByTimeAsync(299_999);
      expect(registrationRequest).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(params.onMachineRegistered).toHaveBeenCalledWith({
        machineId: 'machine-1',
        machine: expect.objectContaining({ id: 'machine-1' }),
      });
    } finally {
      shutdown.resolve();
      await flushTimers();
      await retryWakeSource.stop();
    }
  });

  it.each([400, 401, 403] as const)('registers after a configured gateway recovers from HTTP %s', async status => {
    vi.useFakeTimers();
    const params = createLoopParams();
    const machine = createMachine('machine-1');
    const registration = vi.mocked(params.api.getOrCreateMachine)
      .mockRejectedValueOnce(new ConfiguredHomeGatewayRefusal(status))
      .mockResolvedValueOnce(machine);

    startMachineRegistrationRetryLoop(params);
    await flushTimers();
    expect(registration).toHaveBeenCalledTimes(1);
    expect(params.onMachineRegistered).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(params.machineRegistrationRetryBaseDelayMs);
    expect(registration).toHaveBeenCalledTimes(2);
    expect(params.onMachineRegistered).toHaveBeenCalledExactlyOnceWith({ machineId: machine.id, machine });
  });

  it('settles a terminal content-key mismatch without arming a readiness wake', async () => {
    vi.useFakeTimers();
    const retryWakeSource = createRetryWakeSourceHarness();
    const onRegistrationSettled = vi.fn();

    const params = createLoopParams({
      machineRegistrationRetryWakeSource: retryWakeSource.source,
      onRegistrationSettled,
    });
    const registrationRequest = vi.mocked(params.api.getOrCreateMachine);
    registrationRequest.mockRejectedValueOnce(
      new MachineContentPublicKeyMismatchError('machine-1', 'content_public_key_mismatch'),
    );

    startMachineRegistrationRetryLoop(params);
    await flushTimers();
    expect(onRegistrationSettled).toHaveBeenCalledOnce();

    retryWakeSource.setReady();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(registrationRequest).toHaveBeenCalledTimes(1);
    expect(retryWakeSource.probeReadiness).not.toHaveBeenCalled();
    expect(params.onMachineRegistered).not.toHaveBeenCalled();
  });

  it('settles registration with the Account content re-link recovery when the local root is missing', async () => {
    vi.useFakeTimers();
    const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const onRegistrationSettled = vi.fn();
    const params = createLoopParams({ onRegistrationSettled });
    const recovery = new PairingContentRelinkRequiredError();
    const registrationRequest = vi.mocked(params.api.getOrCreateMachine).mockRejectedValue(recovery);

    try {
      startMachineRegistrationRetryLoop(params);
      await flushTimers();
      expect(onRegistrationSettled).toHaveBeenCalledOnce();
      expect(warning).toHaveBeenCalledWith(expect.stringContaining(recovery.message), expect.objectContaining({ code: recovery.code }));

      await vi.advanceTimersByTimeAsync(params.machineRegistrationRetryBaseDelayMs);
      expect(registrationRequest).toHaveBeenCalledTimes(1);
      expect(params.onMachineRegistered).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it('cleans up a pending readiness wake when shutdown cancels retry sleep', async () => {
    vi.useFakeTimers();
    const retryWakeSource = createRetryWakeSourceHarness();
    await retryWakeSource.source.start();
    const shutdown = createDeferred<void>();

    const params = createLoopParams({
      resolvesWhenShutdownRequested: shutdown.promise,
      isShuttingDown: () => false,
      machineRegistrationRetryWakeSource: retryWakeSource.source,
    });
    const registrationRequest = vi.mocked(params.api.getOrCreateMachine);
    registrationRequest.mockRejectedValueOnce(
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }),
    );

    startMachineRegistrationRetryLoop(params);
    await flushTimers();
    expect(registrationRequest).toHaveBeenCalledTimes(1);

    shutdown.resolve();
    await flushTimers();
    retryWakeSource.setReady();
    await flushTimers();

    expect(registrationRequest).toHaveBeenCalledTimes(1);
    expect(retryWakeSource.source.getState().phase).toBe('shutting_down');
    // The log file writes its lines on a timer of its own.
    logger.flushSync();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retains a registration completed during temporary quiescence and resumes bootstrap exactly once', async () => {
    const registration = createDeferred<Machine>();
    let quiescing = false;
    const setMachineId = vi.fn();
    const params = createLoopParams({
      setMachineId,
      isShuttingDown: () => false,
      isQuiescing: () => quiescing,
    });

    const registrationRequest = vi.mocked(params.api.getOrCreateMachine);
    registrationRequest.mockReturnValueOnce(registration.promise);
    const handle = startMachineRegistrationRetryLoop(params);
    await vi.waitFor(() => expect(registrationRequest).toHaveBeenCalledTimes(1));

    quiescing = true;
    registration.resolve(createMachine('machine-1'));
    await new Promise<void>((resolve) => {
      queueMicrotask(() => {
        expect(setMachineId).not.toHaveBeenCalled();
        expect(params.onMachineRegistered).not.toHaveBeenCalled();
        quiescing = false;
        handle.resume();
        resolve();
      });
    });
    await vi.waitFor(() => expect(params.onMachineRegistered).toHaveBeenCalledTimes(1));

    expect(registrationRequest).toHaveBeenCalledTimes(1);
    expect(setMachineId).toHaveBeenCalledTimes(1);
    expect(params.onMachineRegistered).toHaveBeenCalledWith({
      machineId: 'machine-1',
      machine: expect.objectContaining({ id: 'machine-1' }),
    });
  });
});
