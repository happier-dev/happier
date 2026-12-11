import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { createProviderAccountUsageStore } from '../connectedServices/accountUsage/store';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../connectedServices/accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import { InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry } from '../connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { startDaemonConnectedServiceRuntime } from './startDaemonRuntimeBootstrap';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiClient } from '@/api/api';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { ConnectedServiceRefreshCoordinator } from '../connectedServices/refresh/ConnectedServiceRefreshCoordinator';
import { ConnectedServiceQuotasCoordinator, type QualifiedConnectedAccountQuotaRuntime } from '../connectedServices/quotas/ConnectedServiceQuotasCoordinator';
import { startConnectedServiceRefreshLoop } from '../connectedServices/refresh/startConnectedServiceRefreshLoop';
import { startConnectedServiceQuotasLoop } from '../connectedServices/quotas/startConnectedServiceQuotasLoop';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { createConnectedServiceQuotaLoopCoordinator, createConnectedServiceRefreshLoopCoordinator } from './connectedServiceLoopCoordinators';

afterEach(() => vi.restoreAllMocks());

it.each(['refresh', 'quota', 'quota-currentness'] as const)('cancels the startup %s adapter while its Home read is pending', async mode => {
  const credentials = { token: 'startup-loop-cancellation-fixture', encryption: null };
  const api = await ApiClient.create(credentials);
  let entered!: () => void;
  const requestEntered = new Promise<void>(resolve => { entered = resolve; });
  const releaseReads = new Set<() => void>();
  let requestSignal: AbortSignal | undefined;
  let reads = 0;
  let activeReads = 0;
  // Home HTTP is substituted; the startup adapter, interval loop, coordinator
  // and HTTP client below it all execute their real implementations.
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness' || path === '/v1/account/encryption') {
      const block = mode === 'refresh' ? !path.endsWith('/currentness') : path.endsWith('/currentness');
      if (block) {
        reads++; activeReads++;
        requestSignal = config?.signal instanceof AbortSignal ? config.signal : undefined;
        entered();
        try {
          await new Promise<void>((resolve, reject) => {
            const abort = () => reject(requestSignal?.reason);
            releaseReads.add(() => { requestSignal?.removeEventListener('abort', abort); resolve(); });
            requestSignal?.addEventListener('abort', abort, { once: true });
            if (requestSignal?.aborted) abort();
          });
        } finally { activeReads--; }
      }
      return { status: 200, data: path.endsWith('/currentness')
        ? { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 }
        : { mode: 'plain', updatedAt: 0 } };
    }
    return { status: 404, data: null };
  });
  const refresh = new ConnectedServiceRefreshCoordinator({ api, credentials, machineIdProvider: () => 'machine',
    activeServerDir: '/fixture/active', baseDir: '/fixture/base', refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: Date.now });
  refresh.registerSpawnTarget({ pid: 100, agentId: 'codex', materializationKey: 'startup-cancellation',
    connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {
      'openai-codex': { source: 'connected', profileId: 'work' },
    } } });
  const quota = new ConnectedServiceQuotasCoordinator({ api, credentials,
    ...(mode === 'quota' ? { qualifiedConnectedAccountRuntime: {
      resolvePeerClass: () => 'advertised_v4', listScheduledAccounts: async () => [],
    } as unknown as QualifiedConnectedAccountQuotaRuntime } : {}),
    now: Date.now, randomBytes: length => new Uint8Array(length) });
  const common = { enabled: true, tickMs: 60_000, runImmediately: true, onTickError() {} };
  const loop = mode === 'refresh'
    ? startConnectedServiceRefreshLoop({ ...common,
      coordinator: createConnectedServiceRefreshLoopCoordinator({ coordinator: refresh, skipQualified: false }) })
    : startConnectedServiceQuotasLoop({ ...common,
      coordinator: createConnectedServiceQuotaLoopCoordinator({ coordinator: quota,
        ...(mode === 'quota-currentness' ? { isAccountRuntimeCurrent: async (signal?: AbortSignal) => {
          await fetchAccountEncryptionCurrentness({ token: credentials.token, signal });
          return true;
        } } : {}),
      }) });
  if (!loop) throw new Error('Missing startup loop');
  try {
    await requestEntered;
    const stopping = loop.stop();
    expect(requestSignal?.aborted, 'The startup adapter must carry Stop cancellation to Home I/O').toBe(true);
    await stopping;
    expect(activeReads).toBe(0);
    expect(reads).toBe(1);
  } finally {
    for (const release of releaseReads) release();
    await loop.stop();
  }
});

it('coalesces startup quota wakes until the failed Home admission is due again', async () => {
  vi.useFakeTimers();
  const beganAt = Date.now();
  const tickMs = 60_000;
  const credentials = { token: 'startup-quota-wake-fixture', encryption: null };
  const registry = new ConnectedServiceRuntimeRegistry();
  const attempts: number[] = [];
  const failures: Array<{ error: unknown; wakeReason: unknown }> = [];
  let rejectFirstAdmission!: (reason: unknown) => void;
  const firstAdmission = new Promise<never>((_, reject) => { rejectFirstAdmission = reject; });
  const api = await ApiClient.create(credentials);
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') {
      attempts.push(Date.now() - beganAt);
      if (attempts.length === 1) return await firstAdmission;
      return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 0 } };
    }
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    throw new Error(`Unexpected startup quota read: ${path}`);
  });
  const quota = new ConnectedServiceQuotasCoordinator({ api, credentials,
    now: Date.now, randomBytes: length => new Uint8Array(length) });
  const loop = startConnectedServiceQuotasLoop({
    enabled: true, tickMs, runImmediately: true, startupWakeReason: 'requester-startup',
    onTickError: (error, wakeReason) => { failures.push({ error, wakeReason }); },
    subscribeWake: listener => registry.subscribeTargetRegistrations(() => listener(undefined, 'registration')),
    coordinator: createConnectedServiceQuotaLoopCoordinator({ coordinator: quota,
      isAccountRuntimeCurrent: async (signal?: AbortSignal) => {
        await fetchAccountEncryptionCurrentness({ token: credentials.token, signal });
        return true;
      } }),
  })!;
  const registerTarget = (pid: number) => registry.registerTarget({ pid, agentId: null,
    materializationKey: `startup-quota-wake-${pid}`, connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {} } });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toEqual([0]);
    for (let pid = 100; pid < 120; pid++) registerTarget(pid);
    rejectFirstAdmission(new DOMException('Home admission aborted', 'AbortError'));
    await vi.advanceTimersByTimeAsync(100);
    for (let pid = 120; pid < 140; pid++) registerTarget(pid);
    await vi.advanceTimersByTimeAsync(900);
    expect(failures).toEqual([{
      error: expect.objectContaining({ code: 'account_encryption_currentness_unavailable' }),
      wakeReason: 'requester-startup',
    }]);
    expect(attempts, 'one startup attempt in the first second despite forty wakes').toEqual([0]);
    loop.pause();
    registerTarget(140);
    loop.resume();
    await vi.advanceTimersByTimeAsync(tickMs - 1_001);
    expect(attempts, 'the forced rerun also respects the failure deadline after resume').toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts, 'the due automatic and forced work share one admission').toEqual([0, tickMs]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toEqual([0, tickMs]);
    registerTarget(141);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts, 'ordinary wakes remain immediate after recovery').toEqual([0, tickMs, tickMs + 1_000]);
  } finally {
    await loop.stop();
    vi.useRealTimers();
  }
});

it('does not start quota reads for thirteen requester recoveries without a live quota target', async () => {
  vi.useFakeTimers();
  const credentials = { token: 'startup-requester-recovery-fixture', encryption: null };
  const api = await ApiClient.create(credentials);
  const registry = new ConnectedServiceRuntimeRegistry();
  const reads: AbortSignal[] = [];
  const observedErrors: unknown[] = [];
  const active: NonNullable<Awaited<ReturnType<typeof startDaemonConnectedServiceRuntime>>['connectedServiceQuotasLoopHandle']>[] = [];
  const release = new AbortController();
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
    features: { connectedServices: { enabled: true, quotas: { enabled: true } } }, capabilities: {},
  })))));
  resetServerFeaturesClientForTests();
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path !== '/v1/account/encryption') throw new Error(`Unexpected requester quota read: ${path}`);
    const signal = config?.signal;
    if (!(signal instanceof AbortSignal)) throw new Error('Scheduled Home read is missing its lifetime');
    reads.push(signal);
    await waitForObservation(new Promise<never>(() => {}), AbortSignal.any([signal, release.signal]));
    throw new Error('Slow Home read unexpectedly settled');
  });
  const input = {
    api, credentials, machineId: 'machine', machineIdProvider: () => 'machine',
    runtimeId: 'startup-requester-recovery', activeServerDir: '/fixture/active', happyHomeDir: '/fixture/home',
    processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: 'false' },
    trackedSessionsByKey: new Map(), connectedServiceRuntimeRegistry: registry,
    providerAccountUsageStore: createProviderAccountUsageStore(),
    connectedServiceRuntimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
    connectedServiceAuthGroupPreTurnSwitchCoordinator: {
      credentialHealthSwitchLeases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      switchBeforeTurn: vi.fn(async () => ({ status: 'session_not_found' as const })),
      applyCommittedGeneration: vi.fn(async () => ({ reconciliationDisposition: 'failed' as const, errorCode: 'session_not_found' })),
      applyCredentialUpdate: vi.fn(async () => ({ status: 'failed' as const, errorCode: 'session_not_found' })),
    },
    logger: { debug: (_message: string, detail?: unknown) => observedErrors.push(detail), info() {}, warn() {} },
    accountSettingsSnapshot: () => ({ source: 'network' as const, settings: accountSettingsParse({}),
      settingsVersion: 1, loadedAtMs: Date.now(), settingsSecretsReadKeys: [] }),
  } satisfies Parameters<typeof startDaemonConnectedServiceRuntime>[0];
  const registerTarget = (sessionId: string, pid: number) => registry.registerTarget({
    pid, sessionId, agentId: 'codex', materializationKey: sessionId,
    connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work' } } },
  });
  const createRequesterLoop = async (sessionId: string) => {
    // The production requester registry can also see other Sessions on this Account.
    const scopedRegistry = registry.scopeToRequester(() => true);
    const binding = { requesterQuotaStartupSessionId: sessionId };
    const runtime = await startDaemonConnectedServiceRuntime({ ...input, ...binding, connectedServiceRuntimeRegistry: scopedRegistry });
    const handle = runtime.connectedServiceQuotasLoopHandle;
    if (!handle) throw new Error('Requester quota loop did not start');
    active.push(handle);
    return handle;
  };
  try {
    registerTarget('other-session-on-the-same-account', 99);
    const recovered = await Promise.all(Array.from({ length: 13 }, (_, index) => createRequesterLoop(`archived-${index}`)));
    await vi.advanceTimersByTimeAsync(10);
    await Promise.all(recovered.map(handle => handle.stop()));
    expect(reads, 'temporary recoveries issue zero whole-pass reads in the first second').toHaveLength(0);
    expect(observedErrors.filter(error => typeof error === 'object' && error !== null && 'wakeReason' in error)).toEqual([]);

    await createRequesterLoop('live');
    registerTarget('live', 100);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads, 'an actual requester registration immediately admits its quota pass').toHaveLength(1);

    await createRequesterLoop('other-session-on-the-same-account');
    await vi.advanceTimersByTimeAsync(0);
    expect(reads, 'a requester with an already registered target reads immediately').toHaveLength(2);
  } finally {
    release.abort();
    await Promise.all(active.map(handle => handle.stop()));
    vi.unstubAllGlobals();
    resetServerFeaturesClientForTests();
    vi.useRealTimers();
  }
});
