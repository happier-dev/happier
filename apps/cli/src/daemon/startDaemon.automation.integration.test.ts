import type { ManagedEndpointSupervisorState } from '@happier-dev/connection-supervisor';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaemonState } from '@/api/types';
import { projectPath } from '@/projectPath';
import { legacyPidSessionTrackingKey, mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

import type { ProviderAccountUsagePersistenceScheduler } from './connectedServices/accountUsage/persistence';
import type { RequesterSessionRuntimeContext } from './sessionEncryption/requesterSessionCredentials';

type ShutdownSource = 'happier-app' | 'happier-cli' | 'os-signal' | 'exception';
type MachineConnectionListener = Parameters<import('@/api/apiMachine').ApiMachineClient['onConnectionStateChange']>[0];
type BuildHappyCliSubprocessLaunchSpec = typeof import('@/utils/spawnHappyCLI').buildHappyCliSubprocessLaunchSpec;
let restoreHttpAdapter: (() => void) | null = null;
const homeFeatures = FeaturesResponseSchema.parse({
  features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
  capabilities: {},
});

const harness = vi.hoisted(() => {
  // A real daemon credential is a JWT whose `sub` is the Account. The previous opaque
  // 'token-automation' fixture made every subject-derived startup branch inert, which is exactly
  // how the peer-mediation observability read-path install went unexercised at this boundary.
  const daemonCredentialAccountId = 'account-automation';
  const daemonCredentialToken = [
    Buffer.from(JSON.stringify({ alg: 'none' }), 'utf8').toString('base64url'),
    Buffer.from(JSON.stringify({ sub: daemonCredentialAccountId }), 'utf8').toString('base64url'),
    'signature',
  ].join('.');

  let resolveShutdown: ((value: { source: ShutdownSource; errorMessage?: string }) => void) | null = null;
  let requestShutdownRef: ((source: ShutdownSource, errorMessage?: string) => void) | null = null;
  let autoShutdownAfterAutomationStart = true;

  const automationWorkerStop = vi.fn();
  const automationWorkerRefreshAssignments = vi.fn(async () => {});
  const automationWorkerPause = vi.fn();
  const automationWorkerResume = vi.fn();
  const startAutomationWorker = vi.fn(() => {
    if (autoShutdownAfterAutomationStart && requestShutdownRef) {
      setTimeout(() => requestShutdownRef?.('happier-cli'), 0);
    }
    return {
      stop: automationWorkerStop,
      refreshAssignments: automationWorkerRefreshAssignments,
      catchUp: vi.fn(async () => {}),
      pause: automationWorkerPause,
      resume: automationWorkerResume,
      handleServerUpdate: vi.fn(),
    };
  });

  const providerAccountUsagePersistenceFlush = vi.fn<(timeoutMs: number) => void>();

  const connectedServiceQuotasPause = vi.fn();
  const connectedServiceQuotasResume = vi.fn();
  const connectedServiceQuotasStop = vi.fn();
  const startConnectedServiceQuotasLoop = vi.fn((options: { readiness?: Promise<boolean> }) => ({
    stop: connectedServiceQuotasStop,
    pause: connectedServiceQuotasPause,
    resume: connectedServiceQuotasResume,
    wake: vi.fn(),
    subscribeAfterTick: vi.fn(() => () => {}),
    readiness: options.readiness,
  }));

  // An API created before a mocked process.exit can finish machine acquisition
  // after the next test starts. Its transport and listeners stay with that API.
  function createMachineFixture() {
    const machineConnectionStateListeners = new Set<MachineConnectionListener>();
    const apiMachine = {
      getActiveRpcHandlerExecutions: vi.fn(() => []),
      setRPCHandlers: vi.fn((_handlers: unknown, _deps: unknown) => ({ externalSessionPluginAdmissionOwner: undefined })),
      setSessionPendingResetStartInstalled: vi.fn(async (_installed: boolean) => {}),
      getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
        invokeLocal: vi.fn(async () => ({ ok: true })),
      })),
      registerLiveStreamRelayRoutes: vi.fn(),
      onUpdate: vi.fn(() => () => {}),
      onAccountSettingsVersionHint: vi.fn(() => () => {}),
      onConnectedServicesProjection: vi.fn(() => () => {}),
      onPendingSessionActivationHint: vi.fn(() => () => {}),
      onConnectionStateChange: vi.fn((listener: MachineConnectionListener) => {
        machineConnectionStateListeners.add(listener);
        return () => { machineConnectionStateListeners.delete(listener); };
      }),
      connect: vi.fn((params?: { onConnect?: () => void | Promise<void> }) => {
        // Simulate a reconnect so we can assert automation assignment refresh isn't
        // blocked after the one-time metadata refresh.
        void params?.onConnect?.();
        void params?.onConnect?.();
      }),
      updateMachineMetadata: vi.fn(async () => {}),
      updateDaemonState: vi.fn(async (
        _handler: (state: DaemonState | null) => DaemonState,
      ) => {}),
      awaitPendingRpcRequests: vi.fn(async () => {}),
      registerConnectedAccountDaemonRuntime: vi.fn(),
      registerConnectedAccountPurposeBindingRuntime: vi.fn(),
      onPeerTcpTunnelRelayEnvelope: vi.fn(() => () => {}),
      sendPeerTcpTunnelRelayEnvelope: vi.fn(),
      onMachineLiveStreamRelayEnvelope: vi.fn(() => () => {}),
      sendMachineLiveStreamRelayEnvelope: vi.fn(),
      emitExternalSessionTranscriptUpdate: vi.fn(),
      executeExternalSessionHistoricalImportCommand: vi.fn(async () => ({ ok: true })),
      recoverDaemonTerminalSessionMutationJournals: vi.fn(async (params: {
        bindUsageLimitRecoveryJournals: (sessionIds: readonly string[]) => Promise<unknown>;
      }) => {
        await params.bindUsageLimitRecoveryJournals([]);
        return { recoveredSessionIds: [], retainedSessionIds: [] };
      }),
      resolvePluginResourceSessionAccess: vi.fn(),
      captureMachineSessionTerminal: vi.fn(async (sessionId: string) => ({
        v: 1 as const,
        status: 'already_inactive' as const,
        sessionId,
      })),
      enqueueDaemonTerminalExactTurnEnd: vi.fn(async () => undefined),
      shutdown: vi.fn(),
    };
    return {
      apiMachine,
      emitMachineConnectionState: (state: Parameters<MachineConnectionListener>[0]) => {
        for (const listener of machineConnectionStateListeners) listener(state);
      },
    };
  }
  let machineFixture = createMachineFixture();

  const lockHandle = { release: vi.fn(async () => {}) };

  // PMS-WIRE composition seam: the real `Api` exposes this publisher and `startDaemon` is the only
  // caller. Holding the spy on the harness (not inside the module factory) keeps its call history
  // readable from a test while `vi.clearAllMocks()` resets it between cases.
  const setPeerMediationObservabilityRuntimeActionContextProvider = vi.fn();

  const createDaemonShutdownController = vi.fn(() => {
    const resolvesWhenShutdownRequested = new Promise<{ source: ShutdownSource; errorMessage?: string }>((resolve) => {
      resolveShutdown = resolve;
    });
    const requestShutdown = (source: ShutdownSource, errorMessage?: string) => {
      resolveShutdown?.({ source, errorMessage });
    };
    requestShutdownRef = requestShutdown;
    return {
      requestShutdown,
      resolvesWhenShutdownRequested,
    };
  });

  const createDaemonAuthResult = () => ({
    credentials: {
      token: daemonCredentialToken,
      encryption: {
        type: 'dataKey' as const,
        publicKey: new Uint8Array(32).fill(1),
        machineKey: new Uint8Array(32).fill(2),
      },
    },
    machineId: 'machine-automation',
  });
  const authAndSetupMachineIfNeeded = vi.fn(async () => createDaemonAuthResult());
  const authAndPrepareDaemonMachineIfNeeded = vi.fn(async () => createDaemonAuthResult());

  return {
    providerAccountUsagePersistenceFlush,
    startAutomationWorker,
    automationWorkerStop,
    automationWorkerRefreshAssignments,
    automationWorkerPause,
    automationWorkerResume,
    get apiMachine() { return machineFixture.apiMachine; },
    lockHandle,
    daemonCredentialAccountId,
    daemonCredentialToken,
    setPeerMediationObservabilityRuntimeActionContextProvider,
    startConnectedServiceQuotasLoop,
    connectedServiceQuotasPause,
    connectedServiceQuotasResume,
    connectedServiceQuotasStop,
    createDaemonShutdownController,
    createDaemonAuthResult,
    authAndSetupMachineIfNeeded,
    authAndPrepareDaemonMachineIfNeeded,
    emitMachineConnectionState: (state: Parameters<MachineConnectionListener>[0]) => {
      machineFixture.emitMachineConnectionState(state);
    },
    resetMachineFixture: () => { machineFixture = createMachineFixture(); },
    setAutoShutdownAfterAutomationStart: (value: boolean) => {
      autoShutdownAfterAutomationStart = value;
    },
    requestShutdown: (source: ShutdownSource) => requestShutdownRef?.(source),
  };
});

vi.mock('@/api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/api')>();
  return {
    ...actual,
    ApiClient: {
      create: vi.fn(async (credentials: Parameters<typeof actual.ApiClient.create>[0]) => {
        const apiMachine = harness.apiMachine;
        const api = await actual.ApiClient.create(credentials);
        const createMachineClient = api.machineSyncClient.bind(api);
        const publishContext = api.setPeerMediationObservabilityRuntimeActionContextProvider.bind(api);
        vi.spyOn(api, 'setPeerMediationObservabilityRuntimeActionContextProvider').mockImplementation((provider) => {
          publishContext(provider);
          harness.setPeerMediationObservabilityRuntimeActionContextProvider(provider);
        });
        // Keep real route registrars around the pre-existing remote transport fake.
        return Object.assign(api, {
          machineSyncClient: async (...args: Parameters<typeof createMachineClient>) =>
            Object.assign(await createMachineClient(...args), apiMachine),
        });
      }),
    },
  };
});

vi.mock('@/settings/accountSettings/updateAccountSettingsV2WithRetry', () => {
  let settings: Record<string, unknown> = {};
  let version = 0;
  const updateSettings = vi.fn(async (input: Readonly<{
    mutate?: (current: Readonly<Record<string, unknown>>) => Record<string, unknown>;
    mutation?: Readonly<{ operations: readonly Readonly<
      | { op: 'set'; key: string; value: unknown }
      | { op: 'reset'; key: string }
    >[] }>;
  }>) => {
    if (input.mutation) {
      const next = { ...settings };
      for (const operation of input.mutation.operations) {
        if (operation.op === 'set') next[operation.key] = operation.value;
        else delete next[operation.key];
      }
      settings = next;
    } else if (input.mutate) {
      settings = input.mutate(settings);
    } else {
      throw new Error('Expected Account Settings mutation');
    }
    version += 1;
    return { status: 'applied' as const, settings, version };
  });
  return {
    updateAccountSettingsV2WithRetry: updateSettings,
    updateAccountSettingsV2Once: updateSettings,
    requireAccountSettingsMutationSuccess: (result: Readonly<{ status?: unknown }>) => {
      if (result.status === 'applied' || result.status === 'satisfied' || result.status === 'unchanged') return result;
      throw new Error(`Account Settings mutation did not settle: ${String(result.status)}`);
    },
  };
});

function registeredMachine(machineId: string, didRotateMachineId = false) {
  return {
    machineId,
    didRotateMachineId,
    machine: {
      id: machineId,
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
      encryptionKey: new Uint8Array(32).fill(2),
      encryptionVariant: 'dataKey' as const,
    },
  };
}

vi.mock('@/api/machine/ensureMachineRegistered', () => ({
  ensureMachineRegistered: vi.fn(async ({ machineId }: { machineId: string }) => registeredMachine(machineId)),
}));

vi.mock('@/ui/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ui/logger')>();
  const { join } = await import('node:path');
  const testHome = process.env.HAPPIER_HOME_DIR;
  if (!testHome) throw new Error('Daemon fixture requires the isolated test Home');
  return {
    ...actual,
    logger: new actual.Logger({
      logFilePath: join(testHome, 'logs', 'startDaemon-automation.log'),
      redactFileOutput: true,
      allowDangerousRemoteLogging: false,
      pruneCurrentProcessLogs: false,
    }),
  };
});

vi.mock('@/ui/auth', () => ({
  authAndSetupMachineIfNeeded: harness.authAndSetupMachineIfNeeded,
  authAndPrepareDaemonMachineIfNeeded: harness.authAndPrepareDaemonMachineIfNeeded,
}));

vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return {
    ...actual,
    configuration: {
      ...actual.configuration,
      activeServerId: 'default',
      serverUrl: 'https://api.happier.dev',
      apiServerUrl: 'https://api.happier.dev',
      webappUrl: 'https://happier.dev',
      currentCliVersion: '0.0.0-test',
      publicReleaseRing: 'publicdev',
      daemonSpawnExistingSessionWaitForExitMs: 5_000,
      daemonSpawnExistingSessionWaitForExitPollIntervalMs: 50,
    },
  };
});


vi.mock('@/ui/doctor', () => ({
  getEnvironmentInfo: vi.fn(() => ({})),
}));

vi.mock('@/utils/spawnHappyCLI', () => ({
  buildHappyCliSubprocessInvocation: vi.fn(),
  buildHappyCliSubprocessLaunchSpec: vi.fn<BuildHappyCliSubprocessLaunchSpec>(),
  pruneHappyCliRunnerSnapshots: vi.fn(),
  spawnHappyCLI: vi.fn(() => {
    throw new Error('No subprocess is available in this startup fixture');
  }),
}));

vi.mock('@/session/runtime/catalogHooks', () => ({
  getVendorResumeSupport: vi.fn(async () => () => true),
}));

vi.mock('@/agent/catalog/resolution', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/agent/catalog/resolution')>(),
  resolveAgentCliSubcommand: vi.fn(),
  resolveCatalogAgentId: vi.fn(() => 'codex'),
}));

vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  writeDaemonState: vi.fn(),
  writeDaemonStateForLockOwner: vi.fn(() => true),
  clearDaemonStateForLockOwner: vi.fn(() => true),
  acquireDaemonLock: vi.fn(async () => harness.lockHandle),
  releaseDaemonLock: vi.fn(async () => {}),
  readStoredCredentials: vi.fn(async () => ({
    token: harness.daemonCredentialToken,
    encryption: {
      type: 'dataKey',
      publicKey: new Uint8Array(32).fill(1),
      machineKey: new Uint8Array(32).fill(2),
    },
  })),
}));

vi.mock('@/daemon/deviceLocalSecretStorage', () => ({
  readOrCreateDeviceLocalSecretStorage: vi.fn(async () => ({
    sealJson: vi.fn(() => 'sealed'),
    openJson: vi.fn(() => null),
    deriveOpaqueIdentity: vi.fn(() => 'opaque'),
    deriveSecretKey: vi.fn(() => new Uint8Array(32)),
  })),
}));

vi.mock('./controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('./controlClient')>(),
  cleanupDaemonState: vi.fn(async () => {}),
  ensureDaemonSshTunnel: vi.fn(async () => ({ ok: true })),
  listDaemonSshTunnels: vi.fn(async () => []),
  releaseDaemonSshTunnel: vi.fn(async () => ({ ok: true })),
  resolveDaemonSpawnSessionByNonce: vi.fn(async () => null),
  stopDaemon: vi.fn(async () => {}),
  stopDaemonSshTunnel: vi.fn(async () => ({ ok: true })),
}));

vi.mock('./controlServer', () => ({
  startDaemonControlServer: vi.fn(async () => ({
    port: 43210,
    stop: vi.fn(async () => {}),
  })),
}));

vi.mock('./sessions/reattachFromMarkers', async (importOriginal) => ({
  ...await importOriginal<typeof import('./sessions/reattachFromMarkers')>(),
  reattachTrackedSessionsFromMarkers: vi.fn(async () => ({
    inventoryReliable: true,
    orphanedDeadDaemonSessions: [],
    connectedServiceRestartIntents: [],
  })),
}));

vi.mock('./sessions/onHappySessionWebhook', async (importOriginal) => ({
  ...await importOriginal<typeof import('./sessions/onHappySessionWebhook')>(),
  createOnHappySessionWebhook: vi.fn(() => vi.fn()),
}));

vi.mock('./sessions/visibleConsoleSpawnWaiter', () => ({
  waitForVisibleConsoleSessionWebhook: vi.fn(async () => null),
}));

vi.mock('./sessions/stopSession', () => ({
  createStopSession: vi.fn(() => vi.fn(async () => ({ status: 'stopped' as const }))),
}));

vi.mock('./lifecycle/heartbeat', () => ({
  startDaemonHeartbeatLoop: vi.fn(() => setInterval(() => {}, 60_000)),
}));

vi.mock('@/integrations/tmux', () => ({
  selectPreferredTmuxSessionName: vi.fn(),
  TmuxUtilities: {},
  isTmuxAvailable: vi.fn(() => false),
}));

vi.mock('@/terminal/runtime/terminalConfig', async importOriginal => ({
  ...await importOriginal<typeof import('@/terminal/runtime/terminalConfig')>(),
  resolveTerminalRequestFromSpawnOptions: vi.fn(() => null),
}));

vi.mock('@/terminal/runtime/envVarSanitization', () => ({
  validateEnvVarRecordStrict: vi.fn(() => ({ ok: true, env: {} })),
}));

vi.mock('./machine/metadata', () => ({
  getPreferredHostName: vi.fn(async () => 'host.local'),
  initialMachineMetadata: {},
}));

vi.mock('./lifecycle/shutdown', () => ({
  createDaemonShutdownController: harness.createDaemonShutdownController,
}));

vi.mock('./platform/tmux/spawnConfig', () => ({
  buildTmuxSpawnConfig: vi.fn(),
  buildTmuxWindowEnv: vi.fn(),
}));

vi.mock('./platform/windows/windowsSessionConsoleMode', () => ({
  resolveWindowsRemoteSessionConsoleMode: vi.fn(),
}));

vi.mock('./platform/windows/spawnHappyCliVisibleConsole', () => ({
  startHappySessionInVisibleWindowsConsole: vi.fn(),
}));

vi.mock('./sessionSpawnArgs', () => ({
  buildHappySessionControlArgs: vi.fn(() => []),
}));

vi.mock('./startup/waitForAuthConfig', () => ({
  resolveWaitForAuthConfig: vi.fn(() => ({
    waitForAuthEnabled: false,
    waitForAuthTimeoutMs: 0,
  })),
}));

vi.mock('./startup/ensureSessionDirectory', () => ({
  ensureSessionDirectory: vi.fn(async () => ({ ok: true, directoryCreated: false })),
}));

vi.mock('@/daemon/ownership/evaluateCurrentDaemonOwner', () => ({
  evaluateCurrentDaemonOwner: vi.fn(async () => ({ kind: 'none' })),
}));

vi.mock('@/daemon/ownership/daemonServiceInventory', () => ({
  evaluateDaemonStartupServiceConflict: vi.fn(async () => ({ kind: 'ok' })),
  renderDaemonInstalledServiceConflict: vi.fn(() => ({ title: 'service-conflict', lines: [] })),
}));

vi.mock('./startup/waitForInitialCredentials', () => ({
  waitForInitialCredentials: vi.fn(async () => ({
    action: 'continue',
    daemonLockHandle: harness.lockHandle,
  })),
}));

vi.mock('./spawn/waitForSessionWebhook', () => ({
  waitForSessionWebhook: vi.fn(async () => null),
}));

vi.mock('./spawn/resolveSpawnChildEnvironment', () => ({
  resolveSpawnChildEnvironment: vi.fn(async () => ({
    env: {},
  })),
}));

vi.mock('./automation/automationWorker', () => ({
  startAutomationWorker: harness.startAutomationWorker,
}));

vi.mock('./voiceInference/voiceInferenceWorker', () => ({
  startVoiceInferenceWorker: vi.fn(async () => null),
}));

vi.mock('./connectedServices/accountUsage/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./connectedServices/accountUsage/persistence')>();
  return {
    ...actual,
    createProviderAccountUsagePersistenceScheduler: (...args: Parameters<typeof actual.createProviderAccountUsagePersistenceScheduler>) => {
      const scheduler = actual.createProviderAccountUsagePersistenceScheduler(...args);
      return {
        ...scheduler,
        flush: (timeoutMs: number) => {
          harness.providerAccountUsagePersistenceFlush(timeoutMs);
          return scheduler.flush(timeoutMs);
        },
      };
    },
  };
});

vi.mock('./connectedServices/quotas/resolveConnectedServiceQuotasDaemonOptions', async importOriginal => ({
  ...await importOriginal<typeof import('./connectedServices/quotas/resolveConnectedServiceQuotasDaemonOptions')>(),
  resolveConnectedServiceQuotasDaemonOptions: vi.fn(() => ({
    fetchTimeoutMs: 1_000,
    failureBackoffMinMs: 1_000,
    failureBackoffMaxMs: 60_000,
    failureBackoffJitterPct: 0,
  })),
}));

vi.mock('./connectedServices/quotas/resolveConnectedServicesQuotasDaemonEnabled', () => ({
  resolveConnectedServicesQuotasDaemonEnabled: vi.fn(async () => true),
}));

vi.mock('./connectedServices/quotas/startConnectedServiceQuotasLoop', () => ({
  startConnectedServiceQuotasLoop: harness.startConnectedServiceQuotasLoop,
}));

vi.mock('./shutdownPolicy', () => ({
  getDaemonShutdownExitCode: vi.fn(() => 0),
  getDaemonShutdownWatchdogTimeoutMs: vi.fn(() => 10_000),
}));

vi.mock('@/machines/transfer/directPeerTransport', () => ({
  createDirectPeerTransferRegistry: vi.fn(() => ({
    publishTransfer: vi.fn(() => ({
      endpointCandidates: [],
      expiresAt: 30_000,
    })),
    readPublishedTransfer: vi.fn(() => null),
    resolveOnDemandTransferOnOpen: vi.fn(async () => null),
    clearPublishedTransfer: vi.fn(),
    cleanupExpiredPublishedTransfers: vi.fn(),
    getNextPublishedTransferExpiryAt: vi.fn(() => null),
    hasPublishedTransfers: vi.fn(() => false),
    dispose: vi.fn(async () => {}),
  })),
  requestDirectPeerTransferToFile: vi.fn(async ({ destinationPath }: { destinationPath: string }) => ({
    destinationPath,
    manifestHash: 'sha256:test-manifest',
    sizeBytes: 0,
  })),
  startDirectPeerTransferServer: vi.fn(async () => ({
    port: 46001,
    stop: vi.fn(async () => {}),
  })),
}));

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve: ((value: T) => void) | null = null;
  let reject: ((error: unknown) => void) | null = null;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return {
    promise,
    resolve: (value) => resolve?.(value),
    reject: (error) => reject?.(error),
  };
}

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

const startupWait = { timeout: 30_000 };

async function createMachineClientFixture() {
  const { ApiClient } = await import('@/api/api');
  const { credentials, machineId } = harness.createDaemonAuthResult();
  const api = await ApiClient.create(credentials);
  return api.machineSyncClient(registeredMachine(machineId).machine);
}

describe('startDaemon automation wiring (integration)', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    harness.resetMachineFixture();
    // Home identity/authentication use real clients; only HTTP and native-carrier
    // selection are supplied here, so startup cannot silently wait on a live Home.
    vi.stubEnv('HAPPIER_HOME_CARRIER_POLICY', 'standard_only');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated'
        ? Response.json(homeFeatures)
        : new Response(null, { status: 404 });
    }));
    const { default: axios } = await import('axios');
    const previousAdapter = axios.defaults.adapter;
    restoreHttpAdapter = () => { axios.defaults.adapter = previousAdapter; };
    axios.defaults.adapter = async (config) => {
      const path = new URL(config.url ?? '', config.baseURL).pathname;
      return {
        config,
        data: path === '/v1/account/encryption' ? { mode: 'e2ee' } : {},
        headers: {},
        status: path === '/v1/auth/ping' || path === '/v1/account/encryption' ? 200 : 404,
        statusText: 'fixture',
      };
    };
  });

  afterEach(() => {
    restoreHttpAdapter?.();
    restoreHttpAdapter = null;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    harness.setAutoShutdownAfterAutomationStart(true);
  });

  it('keeps a retired API machine acquisition out of the next fixture connection listeners', async () => {
    const { ApiClient } = await import('@/api/api');
    const { credentials, machineId } = harness.createDaemonAuthResult();
    const retiredApi = await ApiClient.create(credentials);
    harness.resetMachineFixture();
    const currentListener = vi.fn<MachineConnectionListener>();
    harness.apiMachine.onConnectionStateChange(currentListener);
    const retiredClient = await retiredApi.machineSyncClient(registeredMachine(machineId).machine);
    const retiredListener = vi.fn<MachineConnectionListener>();
    retiredClient.onConnectionStateChange(retiredListener);

    const state: Parameters<MachineConnectionListener>[0] = {
      phase: 'online', reason: 'initial_connect', attempt: 0, nextRetryAt: null,
      lastConnectedAt: Date.now(), lastDisconnectedAt: null, lastErrorMessage: null,
    };
    harness.emitMachineConnectionState(state);

    expect(currentListener).toHaveBeenCalledWith(state);
    expect(retiredListener).not.toHaveBeenCalled();
  });

  it('prepares the local identity after startup ownership', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    try {
      const { startDaemon } = await import('./startDaemon');
      await startDaemon();

      expect(harness.authAndPrepareDaemonMachineIfNeeded).toHaveBeenCalledTimes(1);
      expect(harness.authAndSetupMachineIfNeeded).not.toHaveBeenCalled();
      expect(harness.apiMachine.connect).toHaveBeenCalledOnce();
      expect(exitSpy).toHaveBeenCalledWith(0);
    } finally {
      exitSpy.mockRestore();
    }
  });

  it('defers an existing-credential ECONNREFUSED registration outage to the daemon registration runtime', async () => {
    vi.useRealTimers();
    harness.setAutoShutdownAfterAutomationStart(false);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const readinessListeners = new Set<(state: ManagedEndpointSupervisorState) => void>();
    const endpointSupervisor = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      reportFailure: vi.fn(),
      invalidate: vi.fn(),
      subscribe: vi.fn((listener: (state: ManagedEndpointSupervisorState) => void) => {
        readinessListeners.add(listener);
        return () => {
          readinessListeners.delete(listener);
        };
      }),
    };
    const publishReadiness = (state: ManagedEndpointSupervisorState) => {
      for (const listener of [...readinessListeners]) {
        listener(state);
      }
    };
    vi.doMock('@happier-dev/connection-supervisor', async (importOriginal) => ({
      ...await importOriginal<typeof import('@happier-dev/connection-supervisor')>(),
      createManagedEndpointSupervisor: vi.fn(() => endpointSupervisor),
    }));
    vi.doMock('./peer/iroh/daemonMachineIrohRuntime', () => ({
      createDaemonMachineIrohRuntime: vi.fn(async () => ({
        available: false,
        reason: 'native_unavailable',
        message: 'not needed by machine-registration retry coverage',
        shutdown: async () => undefined,
      })),
    }));
    vi.doMock('./peer/iroh/daemonHomeIrohTransport', async (importOriginal) => ({
      ...await importOriginal<typeof import('./peer/iroh/daemonHomeIrohTransport')>(),
      prepareDaemonHomeIrohTransport: vi.fn(async () => ({
        carrier: 'standard',
        observedPath: 'direct',
        release: async () => undefined,
        reacquire: async () => ({ status: 'ready' }),
        verifyAuthenticated: async () => ({ status: 'ready' }),
      })),
      applyDaemonHomeDescriptorRefresh: vi.fn(async () => 'ignored'),
    }));
    vi.doMock('@/server/serverProfiles', async (importOriginal) => ({
      ...await importOriginal<typeof import('@/server/serverProfiles')>(),
      getActiveServerProfile: vi.fn(async () => ({})),
    }));
    const pluginChangeService = {
      requestPluginChange: vi.fn(),
      decidePluginChange: vi.fn(),
      shutdown: vi.fn(async () => {}),
      quiesceForHandoff: vi.fn(async () => ({ resume: vi.fn() })),
      isQuiescing: () => false,
      runHardRevocationCurrentnessChange: vi.fn(),
    };
    vi.doMock('@/plugins/daemon/runtimeOwner', async (importOriginal) => ({
      ...await importOriginal<typeof import('@/plugins/daemon/runtimeOwner')>(),
      createDaemonPluginRuntimeOwner: vi.fn((params: Readonly<Record<string, unknown>>) => ({
        changeService: pluginChangeService,
        initialize: vi.fn(async () => {
          const onInitialRegistryPublished = params.onInitialRegistryPublished as (() => void) | undefined;
          const awaitInitialRuntimeActivation = params.awaitInitialRuntimeActivation as (() => Promise<void>) | undefined;
          const onDurableRegistryApplied = params.onDurableRegistryApplied as (() => void) | undefined;
          onInitialRegistryPublished?.();
          await awaitInitialRuntimeActivation?.();
          onDurableRegistryApplied?.();
        }),
        recoverAccountCensusAfterConnect: vi.fn(async () => {}),
        reportCurrentAvailability: vi.fn(),
        readCatalog: vi.fn(async () => []),
      })),
    }));

    let run: Promise<void> | null = null;
    try {
      const registrationOutage = Object.assign(
        new Error('connect ECONNREFUSED 127.0.0.1:443'),
        { code: 'ECONNREFUSED' },
      );
      harness.authAndSetupMachineIfNeeded.mockRejectedValueOnce(registrationOutage);

      const { ensureMachineRegistered } = await import('@/api/machine/ensureMachineRegistered');
      const ensureMachineRegisteredMock = vi.mocked(ensureMachineRegistered);
      ensureMachineRegisteredMock
        .mockRejectedValueOnce(registrationOutage)
        .mockResolvedValueOnce({
          machineId: 'machine-automation',
          didRotateMachineId: false,
          machine: {
            id: 'machine-automation',
            metadata: {
              host: 'host.local',
              platform: 'test',
              happyCliVersion: '0.0.0-test',
              homeDir: '/tmp/home',
              happyHomeDir: '/tmp/home',
              happyLibDir: projectPath(),
            },
            metadataVersion: 0,
            daemonState: null,
            daemonStateVersion: 0,
            encryptionKey: new Uint8Array(32).fill(1),
            encryptionVariant: 'dataKey',
          },
        });

      const { writeDaemonStateForLockOwner } = await import('@/persistence');
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await vi.waitFor(() => {
        expect(harness.authAndPrepareDaemonMachineIfNeeded).toHaveBeenCalledOnce();
        expect(harness.authAndSetupMachineIfNeeded).not.toHaveBeenCalled();
        expect(writeDaemonStateForLockOwner).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ machineId: 'machine-automation' }),
        );
        expect(ensureMachineRegisteredMock).toHaveBeenCalledTimes(1);
        expect(endpointSupervisor.reportFailure).toHaveBeenCalledOnce();
        expect(endpointSupervisor.invalidate).toHaveBeenCalledOnce();
      }, startupWait);

      publishReadiness({
        phase: 'online',
        reason: 'initial_connect',
        attempt: 0,
        nextRetryAt: null,
        lastConnectedAt: Date.now(),
        lastDisconnectedAt: null,
        lastErrorMessage: null,
        lastProbe: { status: 'ready' },
      });

      await vi.waitFor(() => {
        expect(ensureMachineRegisteredMock).toHaveBeenCalledTimes(2);
      }, startupWait);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      harness.requestShutdown('happier-cli');
      await run?.catch(() => undefined);
      vi.doUnmock('@happier-dev/connection-supervisor');
      vi.doUnmock('./peer/iroh/daemonMachineIrohRuntime');
      vi.doUnmock('./peer/iroh/daemonHomeIrohTransport');
      vi.doUnmock('@/server/serverProfiles');
      vi.doUnmock('@/plugins/daemon/runtimeOwner');
      exitSpy.mockRestore();
    }
  });

  it('publishes the recovered machine identity through the existing startup owner', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    try {
      const { ensureMachineRegistered } = await import('@/api/machine/ensureMachineRegistered');
      const ensureMachineRegisteredMock = vi.mocked(ensureMachineRegistered);
      ensureMachineRegisteredMock.mockResolvedValueOnce(registeredMachine('machine-rotated', true));

      const { stopDaemon } = await import('./controlClient');

      const { writeDaemonStateForLockOwner } = await import('@/persistence');
      const { startDaemon } = await import('./startDaemon');
      await startDaemon();

      expect(stopDaemon).not.toHaveBeenCalled();
      expect(writeDaemonStateForLockOwner).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          machineId: 'machine-rotated',
        }),
      );
      expect(harness.startAutomationWorker).toHaveBeenCalledTimes(1);
    } finally {
      exitSpy.mockRestore();
    }
  });

  it('registers the Machine while Usage startup is waiting for Home inventory', async () => {
    harness.setAutoShutdownAfterAutomationStart(false);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const homeInventory = createDeferred<[]>();
    const listScheduledQualifiedConnectedAccounts = vi.fn(() => homeInventory.promise);
    vi.doMock('./startup/startDaemonRuntimeBootstrap', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./startup/startDaemonRuntimeBootstrap')>();
      // Delay the external Home inventory at the Usage host port. Account catalog
      // startup shares the settings read and must be allowed to settle separately.
      return {
        ...actual,
        startDaemonRuntimeBootstrap: (params: Parameters<typeof actual.startDaemonRuntimeBootstrap>[0]) =>
          actual.startDaemonRuntimeBootstrap({ ...params, listScheduledQualifiedConnectedAccounts }),
      };
    });

    let run: Promise<void> | null = null;
    try {
      const { ensureMachineRegistered } = await import('@/api/machine/ensureMachineRegistered');
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await vi.waitFor(() => expect(listScheduledQualifiedConnectedAccounts).toHaveBeenCalledOnce(), startupWait);
      await vi.waitFor(() => {
        expect(ensureMachineRegistered).toHaveBeenCalledOnce();
        expect(harness.apiMachine.connect).toHaveBeenCalledOnce();
      }, startupWait);
      expect(harness.apiMachine.setRPCHandlers.mock.calls[0]?.[1]).toMatchObject({
        sessionPendingResetStartInstalled: false,
      });
      expect(harness.apiMachine.setSessionPendingResetStartInstalled).not.toHaveBeenCalled();
      homeInventory.resolve([]);
      await vi.waitFor(() => expect(harness.apiMachine.setSessionPendingResetStartInstalled).toHaveBeenCalledExactlyOnceWith(true), startupWait);
      expect(harness.startConnectedServiceQuotasLoop).toHaveBeenCalledTimes(1);
    } finally {
      homeInventory.resolve([]);
      harness.requestShutdown('happier-cli');
      await run;
      vi.doUnmock('./startup/startDaemonRuntimeBootstrap');
      exitSpy.mockRestore();
    }
  });

  it('backs off machine registration retries after transient failures', async () => {
    vi.useRealTimers();
    harness.setAutoShutdownAfterAutomationStart(false);

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    const retryBaseDelayOriginal = process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_BASE_DELAY_MS;
    const retryDelayOriginal = process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_DELAY_MS;
    const retryMaxDelayOriginal = process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_MAX_DELAY_MS;
    const retryJitterOriginal = process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_JITTER_MS;
    delete process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_BASE_DELAY_MS;
    process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_DELAY_MS = '100';
    process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_MAX_DELAY_MS = '1000';
    process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_JITTER_MS = '0';

    let run: Promise<void> | null = null;
    const firstAttempt = createDeferred<ReturnType<typeof registeredMachine>>();
    const secondAttempt = createDeferred<ReturnType<typeof registeredMachine>>();
    const thirdAttempt = createDeferred<ReturnType<typeof registeredMachine>>();
    const success = registeredMachine('machine-automation');
    try {
      const { ensureMachineRegistered } = await import('@/api/machine/ensureMachineRegistered');
      const ensureMachineRegisteredMock = vi.mocked(ensureMachineRegistered);
      ensureMachineRegisteredMock
        .mockImplementationOnce(() => firstAttempt.promise)
        .mockImplementationOnce(() => secondAttempt.promise)
        .mockImplementationOnce(() => thirdAttempt.promise);

      const { startDaemon } = await import('./startDaemon');

      run = startDaemon();
      await vi.waitFor(() => {
        expect(ensureMachineRegisteredMock).toHaveBeenCalledTimes(1);
      }, startupWait);

      vi.useFakeTimers();
      firstAttempt.reject(new Error('transient machine registration failure 1'));
      await vi.advanceTimersByTimeAsync(0);

      await vi.advanceTimersByTimeAsync(99);
      expect(ensureMachineRegisteredMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(ensureMachineRegisteredMock).toHaveBeenCalledTimes(2);

      secondAttempt.reject(new Error('transient machine registration failure 2'));
      await vi.advanceTimersByTimeAsync(0);

      await vi.advanceTimersByTimeAsync(199);
      expect(ensureMachineRegisteredMock).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1);
      expect(ensureMachineRegisteredMock).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(0);

      vi.useRealTimers();
      thirdAttempt.resolve(success);
      await vi.waitFor(() => expect(harness.apiMachine.connect).toHaveBeenCalledOnce(), startupWait);
    } finally {
      vi.useRealTimers();
      harness.requestShutdown('happier-cli');
      firstAttempt.resolve(success);
      secondAttempt.resolve(success);
      thirdAttempt.resolve(success);
      await run;
      restoreEnvVar('HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_BASE_DELAY_MS', retryBaseDelayOriginal);
      restoreEnvVar('HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_DELAY_MS', retryDelayOriginal);
      restoreEnvVar('HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_MAX_DELAY_MS', retryMaxDelayOriginal);
      restoreEnvVar('HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_JITTER_MS', retryJitterOriginal);
      vi.useRealTimers();
      exitSpy.mockRestore();
    }
  });

  it('unrefs and cancels machine registration retry sleep on shutdown', async () => {
    vi.useRealTimers();
    harness.setAutoShutdownAfterAutomationStart(false);

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    const retryBaseDelayOriginal = process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_BASE_DELAY_MS;
    const retryDelayOriginal = process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_DELAY_MS;
    const retryMaxDelayOriginal = process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_MAX_DELAY_MS;
    const retryJitterOriginal = process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_JITTER_MS;
    const retryDelayMs = 60_001;
    process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_BASE_DELAY_MS = String(retryDelayMs);
    process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_DELAY_MS = String(retryDelayMs);
    process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_MAX_DELAY_MS = String(retryDelayMs);
    process.env.HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_JITTER_MS = '0';

    type TimeoutHandle = ReturnType<typeof setTimeout> & { hasRef?: () => boolean };
    const retryTimeoutRef: { current: TimeoutHandle | null } = { current: null };
    let run: Promise<void> | null = null;
    try {
      const { ensureMachineRegistered } = await import('@/api/machine/ensureMachineRegistered');
      const ensureMachineRegisteredMock = vi.mocked(ensureMachineRegistered);
      ensureMachineRegisteredMock.mockRejectedValueOnce(new Error('transient machine registration failure'));

      const { startDaemon } = await import('./startDaemon');

      run = startDaemon();
      await vi.waitFor(() => {
        const retryTimerIndex = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === retryDelayMs);
        expect(retryTimerIndex).toBeGreaterThanOrEqual(0);
        retryTimeoutRef.current = setTimeoutSpy.mock.results[retryTimerIndex]?.value as TimeoutHandle;
      }, startupWait);

      expect(retryTimeoutRef.current?.hasRef?.()).toBe(false);

      harness.requestShutdown('happier-cli');
      await run;
      expect(clearTimeoutSpy).toHaveBeenCalledWith(retryTimeoutRef.current);
      expect(ensureMachineRegisteredMock).toHaveBeenCalledTimes(1);
    } finally {
      harness.requestShutdown('happier-cli');
      if (retryTimeoutRef.current) {
        clearTimeout(retryTimeoutRef.current);
      }
      if (run) {
        await run;
      }
      restoreEnvVar('HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_BASE_DELAY_MS', retryBaseDelayOriginal);
      restoreEnvVar('HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_DELAY_MS', retryDelayOriginal);
      restoreEnvVar('HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_MAX_DELAY_MS', retryMaxDelayOriginal);
      restoreEnvVar('HAPPIER_DAEMON_MACHINE_REGISTRATION_RETRY_JITTER_MS', retryJitterOriginal);
      exitSpy.mockRestore();
    }
  });

  it('publishes the local control address during a failed Machine registration', async () => {
    harness.setAutoShutdownAfterAutomationStart(false);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    let run: Promise<void> | null = null;

    try {
      const { ensureMachineRegistered } = await import('@/api/machine/ensureMachineRegistered');
      vi.mocked(ensureMachineRegistered).mockRejectedValueOnce(new Error('machine registration failure'));

      const { writeDaemonStateForLockOwner } = await import('@/persistence');
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await vi.waitFor(() => {
        expect(ensureMachineRegistered).toHaveBeenCalledOnce();
        expect(writeDaemonStateForLockOwner).toHaveBeenCalledWith(
          harness.lockHandle,
          expect.objectContaining({ httpPort: 43210, machineId: 'machine-automation' }),
        );
      }, startupWait);
      expect(harness.apiMachine.connect).not.toHaveBeenCalled();
    } finally {
      harness.requestShutdown('happier-cli');
      await run;
      exitSpy.mockRestore();
    }
  });

  it('binds exact Session Resource access only after the live machine client is available', async () => {
    harness.setAutoShutdownAfterAutomationStart(false);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const machineRegistrationParams: {
      current: Parameters<
        typeof import('./startup/startDaemonMachineRegistrationRuntime').startDaemonMachineRegistrationRuntime
      >[0] | null;
    } = { current: null };
    const pluginRuntimeOwnerParams: {
      current: Readonly<Record<string, unknown>> | null;
    } = { current: null };
    const pluginChangeService = {
      requestPluginChange: vi.fn(),
      decidePluginChange: vi.fn(),
      shutdown: vi.fn(async () => {}),
      quiesceForHandoff: vi.fn(async () => ({ resume: vi.fn() })),
      isQuiescing: () => false,
      runHardRevocationCurrentnessChange: vi.fn(),
    };
    vi.doMock('@/plugins/daemon/runtimeOwner', async (importOriginal) => ({
      ...await importOriginal<typeof import('@/plugins/daemon/runtimeOwner')>(),
      createDaemonPluginRuntimeOwner: vi.fn((params: Readonly<Record<string, unknown>>) => {
        pluginRuntimeOwnerParams.current = params;
        return {
          changeService: pluginChangeService,
          initialize: vi.fn(async () => {
            const onInitialRegistryPublished = params.onInitialRegistryPublished as
              | (() => void)
              | undefined;
            const awaitInitialRuntimeActivation = params.awaitInitialRuntimeActivation as
              | (() => Promise<void>)
              | undefined;
            const onDurableRegistryApplied = params.onDurableRegistryApplied as
              | (() => void)
              | undefined;
            onInitialRegistryPublished?.();
            await awaitInitialRuntimeActivation?.();
            onDurableRegistryApplied?.();
          }),
          recoverAccountCensusAfterConnect: vi.fn(async () => {}),
          reportCurrentAvailability: vi.fn(),
          readCatalog: vi.fn(async () => []),
        };
      }),
    }));
    vi.doMock('./startup/startDaemonMachineRegistrationRuntime', () => ({
      startDaemonMachineRegistrationRuntime: vi.fn((params) => {
        machineRegistrationParams.current = params;
        return { resume: vi.fn() };
      }),
    }));

    let run: Promise<void> | null = null;
    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await vi.waitFor(() => {
        expect(machineRegistrationParams.current).not.toBeNull();
        expect(pluginRuntimeOwnerParams.current).not.toBeNull();
      }, startupWait);

      // Daemon startup is the production policy boundary. A declared database
      // must not become unavailable merely because the registry owner received
      // no policy injection.
      const daemonDatabaseLimits = pluginRuntimeOwnerParams.current
        ?.daemonDatabaseLimits as Readonly<{
          protocolMaximumDatabaseBytes: number;
          resolvePluginLimits(pluginId: string): Readonly<{
            maximumDatabaseBytes: number;
          }> | null;
        }> | undefined;
      expect(daemonDatabaseLimits).toEqual(expect.objectContaining({
        protocolMaximumDatabaseBytes: expect.any(Number),
        resolvePluginLimits: expect.any(Function),
      }));
      expect(daemonDatabaseLimits?.resolvePluginLimits('examples.background-indexer'))
        .toEqual(expect.objectContaining({
          maximumDatabaseBytes: expect.any(Number),
        }));

      // Collection admission AND plugin-facing feature decisions consume the daemon's
      // existing feature snapshot cache through one supplied resolver; neither may
      // create a second feature fetch/currentness path.
      const resolveServerFeaturesSnapshot = pluginRuntimeOwnerParams.current
        ?.resolveServerFeaturesSnapshot as (() => unknown) | undefined;
      expect(resolveServerFeaturesSnapshot).toEqual(expect.any(Function));
      expect(
        (pluginRuntimeOwnerParams.current?.accountStorageDependencies as Readonly<{
          resolveServerFeaturesSnapshot?: () => unknown;
        }> | undefined)?.resolveServerFeaturesSnapshot,
      ).toBeUndefined();
      await vi.waitFor(() => {
        expect(resolveServerFeaturesSnapshot?.()).toMatchObject({
          status: 'ready',
          features: homeFeatures,
          provenance: 'authenticated',
        });
      });

      const resolveSessionResourceAccess = pluginRuntimeOwnerParams.current
        ?.resolveSessionResourceAccess as ((input: Readonly<{
          accountId: string;
          sessionId: string;
          signal: AbortSignal;
        }>) => Promise<unknown>) | undefined;
      if (!resolveSessionResourceAccess) {
        throw new Error('expected exact Session Resource access resolver');
      }
      const signal = new AbortController().signal;
      const input = Object.freeze({
        accountId: 'account-resource-access',
        sessionId: 'session-resource-access',
        signal,
      });

      await expect(resolveSessionResourceAccess(input)).rejects.toThrow(
        'plugin_resource_session_access_unavailable',
      );
      expect(harness.apiMachine.resolvePluginResourceSessionAccess).not.toHaveBeenCalled();

      const sentinel = Object.freeze({
        accountId: input.accountId,
        throughCursor: 17,
        status: 'available' as const,
      });
      harness.apiMachine.resolvePluginResourceSessionAccess.mockResolvedValueOnce(sentinel);
      const onMachineSyncRuntime = machineRegistrationParams.current?.onMachineSyncRuntime;
      if (!onMachineSyncRuntime) throw new Error('expected machine sync runtime callback');
      harness.apiMachine.updateDaemonState.mockClear();
      const apiMachine = await createMachineClientFixture();
      await onMachineSyncRuntime({
        apiMachine,
        apiMachineForSessions: apiMachine,
        automationWorker: null,
        roleActivations: null,
        daemonConnectivityCoordinator: null,
        machineConnectionStateCleanup: null,
        stopPeerMediationLoopbackServer: async () => {},
        stopMachineIrohAcceptor: async () => {},
        resumeMachineConnectionPublications: async () => {},
        daemonSessionMutationCustody: {
          bindRecoveredJournals: async () => ({
            boundSessionIds: [],
            retainedSessionIds: [],
          }),
          close: async () => {},
          stage: async () => {},
        },
        providerOperationsProducer: {
          machineServices: {},
          bind: vi.fn(),
        },
      } as unknown as Parameters<typeof onMachineSyncRuntime>[0]);

      await expect(resolveSessionResourceAccess(input)).resolves.toBe(sentinel);
      expect(harness.apiMachine.resolvePluginResourceSessionAccess).toHaveBeenCalledOnce();
      expect(harness.apiMachine.resolvePluginResourceSessionAccess).toHaveBeenCalledWith(input);
      const applyPublishedDaemonState = (initialState: DaemonState): DaemonState =>
        harness.apiMachine.updateDaemonState.mock.calls.reduce((state, [update]) => update(state), initialState);
      const currentDaemonState = applyPublishedDaemonState({ status: 'running', pid: 17 });
      const initialProjectionRevision = currentDaemonState.contributionRegistryProjectionRevision;
      expect(initialProjectionRevision).toBeGreaterThan(0);

      harness.apiMachine.updateDaemonState.mockClear();
      const onRuntimeProjectionInvalidated = pluginRuntimeOwnerParams.current
        ?.onRuntimeProjectionInvalidated;
      if (typeof onRuntimeProjectionInvalidated !== 'function') {
        throw new Error('expected runtime projection invalidation publisher');
      }
      onRuntimeProjectionInvalidated();
      expect(applyPublishedDaemonState(currentDaemonState)).toMatchObject({
        contributionRegistryProjectionRevision: (initialProjectionRevision ?? 0) + 1,
      });
      harness.requestShutdown('happier-cli');
    } finally {
      harness.requestShutdown('happier-cli');
      await run?.catch(() => undefined);
      vi.doUnmock('./startup/startDaemonMachineRegistrationRuntime');
      vi.doUnmock('@/plugins/daemon/runtimeOwner');
      exitSpy.mockRestore();
    }
  });

  it('does not publish a machine-sync attempt rejected during post-publication handoff', async () => {
    harness.setAutoShutdownAfterAutomationStart(false);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const machineRegistrationParams: {
      current: Parameters<
        typeof import('./startup/startDaemonMachineRegistrationRuntime').startDaemonMachineRegistrationRuntime
      >[0] | null;
    } = { current: null };
    const pluginRuntimeOwnerParams: {
      current: Readonly<Record<string, unknown>> | null;
    } = { current: null };
    const pluginChangeService = {
      requestPluginChange: vi.fn(),
      decidePluginChange: vi.fn(),
      shutdown: vi.fn(async () => {}),
      quiesceForHandoff: vi.fn(async () => ({ resume: vi.fn() })),
      isQuiescing: () => false,
      runHardRevocationCurrentnessChange: vi.fn(),
    };
    vi.doMock('@/plugins/daemon/runtimeOwner', async (importOriginal) => ({
      ...await importOriginal<typeof import('@/plugins/daemon/runtimeOwner')>(),
      createDaemonPluginRuntimeOwner: vi.fn((params: Readonly<Record<string, unknown>>) => {
        pluginRuntimeOwnerParams.current = params;
        return {
          changeService: pluginChangeService,
          initialize: vi.fn(async () => {
            const onInitialRegistryPublished = params.onInitialRegistryPublished as
              | (() => void)
              | undefined;
            const awaitInitialRuntimeActivation = params.awaitInitialRuntimeActivation as
              | (() => Promise<void>)
              | undefined;
            onInitialRegistryPublished?.();
            await awaitInitialRuntimeActivation?.();
          }),
          recoverAccountCensusAfterConnect: vi.fn(async () => {}),
          reportCurrentAvailability: vi.fn(),
          readCatalog: vi.fn(async () => []),
        };
      }),
    }));
    vi.doMock('./startup/startDaemonMachineRegistrationRuntime', () => ({
      startDaemonMachineRegistrationRuntime: vi.fn((params) => {
        machineRegistrationParams.current = params;
        return { resume: vi.fn() };
      }),
    }));
    const firstIdentityFailure = new Error('first-attempt-installation-identity-failure');
    vi.doMock('./identity/store', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./identity/store')>();
      return { ...actual, readOrCreateInstallationIdentity: vi.fn(actual.readOrCreateInstallationIdentity) };
    });
    vi.doMock('@/settings/accountSettings/warmActiveAccountSettingsSnapshot', () => ({
      warmActiveAccountSettingsSnapshotBestEffort: vi.fn(async () => false),
    }));
    vi.doMock('@/plugins/runtime/webhooks/pluginWebhookDaemonWorker', () => ({
      startPluginWebhookDaemonWorkerV1: vi.fn(() => ({
        trigger: vi.fn(),
        stop: vi.fn(async () => {}),
      })),
    }));
    vi.doMock('@/plugins/runtime/webhooks/pluginWebhookDaemonWake', () => ({
      attachPluginWebhookDaemonWakeV1: vi.fn(() => () => {}),
    }));

    let run: Promise<void> | null = null;
    try {
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await vi.waitFor(() => {
        expect(exitSpy).not.toHaveBeenCalled();
        expect(pluginRuntimeOwnerParams.current).not.toBeNull();
        expect(machineRegistrationParams.current).not.toBeNull();
      }, startupWait);

      const resolveSessionResourceAccess = pluginRuntimeOwnerParams.current
        ?.resolveSessionResourceAccess as ((input: Readonly<{
          accountId: string;
          sessionId: string;
          signal: AbortSignal;
        }>) => Promise<unknown>) | undefined;
      if (!resolveSessionResourceAccess) {
        throw new Error('expected exact Session Resource access resolver');
      }
      const providerSource = pluginRuntimeOwnerParams.current?.providers as Readonly<{
        bind(binding: Readonly<{ signal: AbortSignal; isCurrent(): boolean }>): Readonly<{
          connections: Readonly<{
            describe(request: unknown): Promise<unknown>;
          }>;
        }>;
      }> | undefined;
      if (!providerSource) throw new Error('expected Provider operations source');
      const pluginAdmissionOwner = pluginRuntimeOwnerParams.current
        ?.externalSessionPluginAdmissionOwner as Readonly<{
          materializeStart(input: unknown): Promise<unknown>;
        }> | undefined;
      if (!pluginAdmissionOwner) {
        throw new Error('expected external-session plugin admission owner');
      }
      const onMachineSyncRuntime = machineRegistrationParams.current?.onMachineSyncRuntime;
      if (!onMachineSyncRuntime) throw new Error('expected machine sync runtime callback');
      const input = Object.freeze({
        accountId: 'account-resource-access',
        sessionId: 'session-resource-access',
        signal: new AbortController().signal,
      });
      const providerBinding = Object.freeze({
        signal: new AbortController().signal,
        isCurrent: () => true,
      });
      const staleResourceAccess = Object.freeze({
        accountId: input.accountId,
        throughCursor: 13,
        status: 'available' as const,
      });
      const firstProviderDescribe = vi.fn(async () => ({
        status: 'success' as const,
        connections: [],
      }));
      const firstProviderBind = vi.fn(() => Object.freeze({
        connections: Object.freeze({ describe: firstProviderDescribe }),
      }));
      const firstMaterializeStart = vi.fn(async () => ({
        ok: true as const,
        source: 'retired-attempt',
      }));
      const firstApiMachine = Object.assign(await createMachineClientFixture(), {
        resolvePluginResourceSessionAccess: vi.fn(async () => staleResourceAccess),
        registerConnectedAccountDaemonRuntime: vi.fn(),
        registerConnectedAccountPurposeBindingRuntime: vi.fn(),
      });

      const { readOrCreateInstallationIdentity } = await import('./identity/store');
      const readIdentity = vi.mocked(readOrCreateInstallationIdentity);
      readIdentity.mockClear();
      readIdentity.mockRejectedValueOnce(firstIdentityFailure);

      // No replacement callback is supplied between attempts. These probes
      // therefore observe whether the failed attempt remains globally selected
      // while the registration retry waits.
      await expect(onMachineSyncRuntime({
        apiMachine: firstApiMachine,
        apiMachineForSessions: firstApiMachine,
        externalSessionPluginAdmissionOwner: {
          materializeStart: firstMaterializeStart,
        },
        automationWorker: null,
        roleActivations: null,
        daemonConnectivityCoordinator: null,
        machineConnectionStateCleanup: null,
        stopPeerMediationLoopbackServer: async () => {},
        stopMachineIrohAcceptor: async () => {},
        resumeMachineConnectionPublications: async () => {},
        daemonSessionMutationCustody: {
          bindRecoveredJournals: async () => ({
            boundSessionIds: [],
            retainedSessionIds: [],
          }),
          close: async () => {},
          stage: async () => {},
        },
        providerOperationsProducer: {
          machineServices: {},
          bind: firstProviderBind,
        },
      } as unknown as Parameters<typeof onMachineSyncRuntime>[0])).rejects.toBe(firstIdentityFailure);

      expect(readOrCreateInstallationIdentity).toHaveBeenCalledOnce();
      await expect(resolveSessionResourceAccess(input)).rejects.toThrow(
        'plugin_resource_session_access_unavailable',
      );
      expect(firstApiMachine.resolvePluginResourceSessionAccess).not.toHaveBeenCalled();
      await expect(providerSource.bind(providerBinding).connections.describe({}))
        .rejects.toMatchObject({ code: 'plugin_service_unavailable' });
      expect(firstProviderBind).not.toHaveBeenCalled();
      await expect(pluginAdmissionOwner.materializeStart({})).resolves.toMatchObject({
        ok: false,
        error: { code: 'source_unavailable' },
      });
      expect(firstMaterializeStart).not.toHaveBeenCalled();
      // Attachment configures this attempt's local registrar before the later
      // webhook failure. The daemon-wide access probes above must still refuse it.
      expect(firstApiMachine.registerConnectedAccountDaemonRuntime).toHaveBeenCalledOnce();
      expect(firstApiMachine.registerConnectedAccountPurposeBindingRuntime).toHaveBeenCalledOnce();

      const sentinel = Object.freeze({
        accountId: input.accountId,
        throughCursor: 17,
        status: 'available' as const,
      });
      const secondApiMachine = Object.assign(await createMachineClientFixture(), {
        resolvePluginResourceSessionAccess: vi.fn(async () => sentinel),
        registerConnectedAccountDaemonRuntime: vi.fn(),
        registerConnectedAccountPurposeBindingRuntime: vi.fn(),
      });
      const secondProviderDescribe = vi.fn(async () => ({
        status: 'success' as const,
        connections: [],
      }));
      const secondProviderBind = vi.fn(() => Object.freeze({
        connections: Object.freeze({ describe: secondProviderDescribe }),
      }));
      const secondMaterializeStart = vi.fn(async () => ({
        ok: true as const,
        source: 'current-attempt',
      }));
      await onMachineSyncRuntime({
        apiMachine: secondApiMachine,
        apiMachineForSessions: secondApiMachine,
        externalSessionPluginAdmissionOwner: {
          materializeStart: secondMaterializeStart,
        },
        automationWorker: null,
        roleActivations: null,
        daemonConnectivityCoordinator: null,
        machineConnectionStateCleanup: null,
        stopPeerMediationLoopbackServer: async () => {},
        stopMachineIrohAcceptor: async () => {},
        resumeMachineConnectionPublications: async () => {},
        daemonSessionMutationCustody: {
          bindRecoveredJournals: async () => ({
            boundSessionIds: [],
            retainedSessionIds: [],
          }),
          close: async () => {},
          stage: async () => {},
        },
        providerOperationsProducer: {
          machineServices: {},
          bind: secondProviderBind,
        },
      } as unknown as Parameters<typeof onMachineSyncRuntime>[0]);

      await expect(resolveSessionResourceAccess(input)).resolves.toBe(sentinel);
      expect(secondApiMachine.resolvePluginResourceSessionAccess).toHaveBeenCalledOnce();
      await expect(providerSource.bind(providerBinding).connections.describe({}))
        .resolves.toMatchObject({ status: 'success' });
      expect(secondProviderBind).toHaveBeenCalledWith(providerBinding);
      await expect(pluginAdmissionOwner.materializeStart({})).resolves.toMatchObject({
        ok: true,
        source: 'current-attempt',
      });
      expect(secondMaterializeStart).toHaveBeenCalledOnce();
      expect(secondApiMachine.registerConnectedAccountDaemonRuntime).toHaveBeenCalledExactlyOnceWith(
        firstApiMachine.registerConnectedAccountDaemonRuntime.mock.calls[0]?.[0],
      );
      expect(secondApiMachine.registerConnectedAccountPurposeBindingRuntime).toHaveBeenCalledExactlyOnceWith(
        firstApiMachine.registerConnectedAccountPurposeBindingRuntime.mock.calls[0]?.[0],
      );
      harness.requestShutdown('happier-cli');
    } finally {
      harness.requestShutdown('happier-cli');
      await run?.catch(() => undefined);
      vi.doUnmock('@/plugins/runtime/webhooks/pluginWebhookDaemonWake');
      vi.doUnmock('@/plugins/runtime/webhooks/pluginWebhookDaemonWorker');
      vi.doUnmock('@/settings/accountSettings/warmActiveAccountSettingsSnapshot');
      vi.doUnmock('./identity/store');
      vi.doUnmock('./startup/startDaemonMachineRegistrationRuntime');
      vi.doUnmock('@/plugins/daemon/runtimeOwner');
      exitSpy.mockRestore();
    }
  });

  it('fences daemon publication and resumes retained startup work after an aborted handoff', async () => {
    harness.setAutoShutdownAfterAutomationStart(false);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    let quiescing = false;
    const transferRuntimeStateResume = vi.fn(async () => {});
    const machineRegistrationResume = vi.fn();
    const machineConnectionPublicationsResume = vi.fn(async () => {});
    const runtimeBootstrapParams: {
      current: Parameters<
        typeof import('./startup/startDaemonRuntimeBootstrap').startDaemonRuntimeBootstrap
      >[0] | null;
    } = { current: null };
    const machineRegistrationParams: {
      current: Parameters<
        typeof import('./startup/startDaemonMachineRegistrationRuntime').startDaemonMachineRegistrationRuntime
      >[0] | null;
    } = { current: null };
    const pluginRuntimeOwnerParams: {
      current: Readonly<Record<string, unknown>> | null;
    } = { current: null };
    let pluginRuntimeInitializationSettled = false;
    const pluginChangeService = {
      requestPluginChange: vi.fn(),
      decidePluginChange: vi.fn(),
      shutdown: vi.fn(async () => {}),
      quiesceForHandoff: vi.fn(async () => {
        quiescing = true;
        return { resume: () => { quiescing = false; } };
      }),
      isQuiescing: () => quiescing,
      runHardRevocationCurrentnessChange: vi.fn(),
    };
    vi.doMock('@/plugins/daemon/runtimeOwner', async (importOriginal) => ({
      ...await importOriginal<typeof import('@/plugins/daemon/runtimeOwner')>(),
      createDaemonPluginRuntimeOwner: vi.fn((params: Readonly<Record<string, unknown>>) => {
        pluginRuntimeOwnerParams.current = params;
        return {
          changeService: pluginChangeService,
          initialize: vi.fn(async () => {
            const onInitialRegistryPublished = params.onInitialRegistryPublished as
              | (() => void)
              | undefined;
            const awaitInitialRuntimeActivation = params.awaitInitialRuntimeActivation as
              | (() => Promise<void>)
              | undefined;
            onInitialRegistryPublished?.();
            await awaitInitialRuntimeActivation?.();
            pluginRuntimeInitializationSettled = true;
          }),
          recoverAccountCensusAfterConnect: vi.fn(async () => {}),
          reportCurrentAvailability: vi.fn(),
          readCatalog: vi.fn(async () => []),
        };
      }),
    }));
    vi.doMock('./startup/startDaemonMachineRegistrationRuntime', () => ({
      startDaemonMachineRegistrationRuntime: vi.fn((params) => {
        machineRegistrationParams.current = params;
        return { resume: machineRegistrationResume };
      }),
    }));
    vi.doMock('./startup/startDaemonRuntimeBootstrap', async () => {
      const actual = await vi.importActual<typeof import('./startup/startDaemonRuntimeBootstrap')>(
        './startup/startDaemonRuntimeBootstrap',
      );
      return {
        ...actual,
        startDaemonRuntimeBootstrap: vi.fn(async (params) => {
          runtimeBootstrapParams.current = params;
          const runtime = await actual.startDaemonRuntimeBootstrap(params);
          return {
            ...runtime,
            transferRuntimeStatePublisher: runtime.transferRuntimeStatePublisher
              ? {
                  ...runtime.transferRuntimeStatePublisher,
                  resume: transferRuntimeStateResume,
                }
              : null,
          };
        }),
      };
    });
    vi.doMock('./lifecycle/requestDaemonSelfRestartWithLockHandoff', async () => {
      const actual = await vi.importActual<
        typeof import('./lifecycle/requestDaemonSelfRestartWithLockHandoff')
      >('./lifecycle/requestDaemonSelfRestartWithLockHandoff');
      return {
        ...actual,
        requestDaemonSelfRestartWithLockHandoff: vi.fn(async (params) => {
          const handoffQuiescence = await params.quiesceBeforeLockRelease();
          await handoffQuiescence.resume();
          return { status: 'spawn_failed' };
        }),
      };
    });

    let run: Promise<void> | null = null;
    try {
      const { writeDaemonStateForLockOwner } = await import('@/persistence');
      const { startDaemonHeartbeatLoop } = await import('./lifecycle/heartbeat');
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await vi.waitFor(() => {
        expect(machineRegistrationParams.current).not.toBeNull();
        expect(startDaemonHeartbeatLoop).toHaveBeenCalledOnce();
      }, startupWait);
      vi.mocked(writeDaemonStateForLockOwner).mockClear();
      quiescing = true;
      const heartbeatParams = vi.mocked(startDaemonHeartbeatLoop).mock.calls[0]?.[0];
      machineRegistrationParams.current?.setMachineId('machine-after-handoff');

      expect.soft(heartbeatParams?.isShuttingDown?.()).toBe(true);
      expect.soft(runtimeBootstrapParams.current?.isDaemonQuiescing?.()).toBe(true);
      expect.soft(machineRegistrationParams.current?.isShuttingDown()).toBe(false);
      expect.soft(machineRegistrationParams.current?.isQuiescing?.()).toBe(true);
      expect.soft(machineRegistrationParams.current?.bootstrapRuntime.isShuttingDown()).toBe(true);
      expect.soft(writeDaemonStateForLockOwner).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          machineId: 'machine-after-handoff',
        }),
      );

      harness.apiMachine.recoverDaemonTerminalSessionMutationJournals.mockClear();
      const onMachineSyncRuntime = machineRegistrationParams.current?.onMachineSyncRuntime;
      if (!onMachineSyncRuntime) throw new Error('expected machine sync runtime callback');
      const providerSource = pluginRuntimeOwnerParams.current?.providers as Readonly<{
        bind(binding: Readonly<{ signal: AbortSignal; isCurrent(): boolean }>): unknown;
      }> | undefined;
      if (!providerSource) throw new Error('expected Provider operations source');
      const providerBinding = Object.freeze({
        signal: new AbortController().signal,
        isCurrent: () => true,
      });
      const earlyProviderService = providerSource.bind(providerBinding) as Readonly<{
        connections: Readonly<{
          describe(request: unknown): Promise<unknown>;
        }>;
      }> | null;
      expect(earlyProviderService).not.toBeNull();
      expect(pluginRuntimeInitializationSettled).toBe(false);
      const providerDescribe = vi.fn(async () => ({
        status: 'success' as const,
        connections: [],
      }));
      const providerService = Object.freeze({
        connections: Object.freeze({ describe: providerDescribe }),
      });
      const providerBind = vi.fn(() => providerService);
      // Test harness boundary: this fixture supplies only the settled runtime fields the callback reads.
      await onMachineSyncRuntime({
        apiMachine: await createMachineClientFixture(),
        apiMachineForSessions: null,
        automationWorker: null,
        roleActivations: null,
        daemonConnectivityCoordinator: null,
        machineConnectionStateCleanup: null,
        stopPeerMediationLoopbackServer: async () => {},
        stopMachineIrohAcceptor: async () => {},
        resumeMachineConnectionPublications: machineConnectionPublicationsResume,
        daemonSessionMutationCustody: {
          bindRecoveredJournals: async () => ({
            boundSessionIds: [],
            retainedSessionIds: [],
          }),
          close: async () => {},
          stage: async () => {},
        },
        providerOperationsProducer: {
          machineServices: {},
          bind: providerBind,
        },
      } as unknown as Parameters<typeof onMachineSyncRuntime>[0]);
      await expect(earlyProviderService?.connections.describe({}))
        .resolves.toMatchObject({ status: 'success' });
      expect(providerDescribe).toHaveBeenCalledWith({}, undefined);
      expect(providerBind).toHaveBeenCalledWith(providerBinding);
      expect(pluginRuntimeInitializationSettled).toBe(true);
      expect(harness.apiMachine.recoverDaemonTerminalSessionMutationJournals).not.toHaveBeenCalled();

      vi.mocked(writeDaemonStateForLockOwner).mockClear();
      // A write that fails must not keep the paused work below from resuming.
      vi.mocked(writeDaemonStateForLockOwner).mockImplementationOnce(() => { throw new Error('ENOSPC'); });
      await heartbeatParams?.requestSelfRestart?.({} as never);
      expect(pluginChangeService.quiesceForHandoff).toHaveBeenCalledOnce();
      // A successor that started and ended has replaced and removed the published state.
      expect(writeDaemonStateForLockOwner).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ pid: process.pid, httpPort: expect.any(Number), controlToken: expect.any(String) }),
      );
      expect(quiescing).toBe(false);
      expect(machineRegistrationResume).toHaveBeenCalledOnce();
      expect(machineConnectionPublicationsResume).toHaveBeenCalledOnce();
      expect(transferRuntimeStateResume).toHaveBeenCalledOnce();
      expect(harness.apiMachine.recoverDaemonTerminalSessionMutationJournals).toHaveBeenCalledOnce();
    } finally {
      harness.requestShutdown('happier-cli');
      await run?.catch(() => undefined);
      vi.doUnmock('./startup/startDaemonMachineRegistrationRuntime');
      vi.doUnmock('./startup/startDaemonRuntimeBootstrap');
      vi.doUnmock('./lifecycle/requestDaemonSelfRestartWithLockHandoff');
      vi.doUnmock('@/plugins/daemon/runtimeOwner');
      exitSpy.mockRestore();
    }
  });

  it.each([true, false])('tells the next daemon that this computer received the Account key, and uses what it was told itself (key received: %s)', async (keyReceived) => {
    harness.setAutoShutdownAfterAutomationStart(false);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const { credentials } = harness.createDaemonAuthResult();
    const handoff = vi.fn(async (_params: { selfRestartParams: { accountKeyReceived?: boolean } }) => ({ status: 'spawn_failed' }));
    const startPass = vi.fn(async (_input: { accountKeyReceived?: boolean }) => ({ status: 'disabled' }));
    vi.doMock('./lifecycle/requestDaemonSelfRestartWithLockHandoff', () => ({ requestDaemonSelfRestartWithLockHandoff: handoff }));
    vi.doMock('./plannedRunnerRestart/restartStaleRunnersAfterDaemonStart', () => ({ restartStaleRunnersAfterDaemonStart: startPass }));
    // Renewing reads the saved sign-in and asks the Home; the renewed token differs in both cases.
    vi.doMock('@/auth/refreshStoredCredentials', async (importOriginal) => ({
      ...await importOriginal<typeof import('@/auth/refreshStoredCredentials')>(),
      renewStoredCredentialsForActiveHome: vi.fn(async () => ({
        ...credentials,
        token: `${credentials.token}-renewed`,
        encryption: { ...credentials.encryption, ...(keyReceived ? { contentRoot: new Uint8Array(32).fill(3) } : {}) },
      })),
    }));
    if (keyReceived) process.env.HAPPIER_DAEMON_ACCOUNT_KEY_RECEIVED = '1';

    let run: Promise<void> | null = null;
    try {
      const { startDaemonHeartbeatLoop } = await import('./lifecycle/heartbeat');
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await vi.waitFor(() => expect(startPass).toHaveBeenCalledOnce(), startupWait);
      expect(startPass.mock.calls[0]?.[0].accountKeyReceived).toBe(keyReceived);
      expect(process.env.HAPPIER_DAEMON_ACCOUNT_KEY_RECEIVED).toBeUndefined();

      const heartbeat = vi.mocked(startDaemonHeartbeatLoop).mock.calls[0]?.[0];
      expect(await heartbeat?.renewCredentials?.()).toBe(true);
      await heartbeat?.requestSelfRestart?.({} as never);
      expect(handoff.mock.calls[0]?.[0].selfRestartParams.accountKeyReceived).toBe(keyReceived);
    } finally {
      delete process.env.HAPPIER_DAEMON_ACCOUNT_KEY_RECEIVED;
      harness.requestShutdown('happier-cli');
      await run?.catch(() => undefined);
      vi.doUnmock('./lifecycle/requestDaemonSelfRestartWithLockHandoff');
      vi.doUnmock('./plannedRunnerRestart/restartStaleRunnersAfterDaemonStart');
      vi.doUnmock('@/auth/refreshStoredCredentials');
      exitSpy.mockRestore();
    }
  });

  it('starts automation worker after machine sync bootstrap and stops it on shutdown', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    try {
      const { startDaemon } = await import('./startDaemon');
      await startDaemon();

      expect(harness.startAutomationWorker).toHaveBeenCalledTimes(1);
      expect(harness.startAutomationWorker).toHaveBeenCalledWith(
        expect.objectContaining({
          token: harness.daemonCredentialToken,
          machineId: 'machine-automation',
        }),
      );
      expect(harness.apiMachine.setRPCHandlers).toHaveBeenCalledTimes(1);
      expect(harness.automationWorkerStop).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(0);
    } finally {
      exitSpy.mockRestore();
    }
  });

  it('constructs and attaches the connected-account command owner before machine RPC becomes reachable', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    let run: Promise<void> | null = null;

    try {
      harness.setAutoShutdownAfterAutomationStart(false);
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await vi.waitFor(() => {
        expect(harness.apiMachine.registerConnectedAccountDaemonRuntime).toHaveBeenCalledTimes(1);
        expect(harness.apiMachine.setRPCHandlers).toHaveBeenCalledTimes(1);
      }, { timeout: 30_000 });
      expect(harness.apiMachine.registerConnectedAccountDaemonRuntime).toHaveBeenCalledWith(
        expect.objectContaining({
          execute: expect.any(Function),
        }),
      );
      expect(harness.apiMachine.registerConnectedAccountDaemonRuntime)
        .toHaveBeenCalledBefore(harness.apiMachine.setRPCHandlers);

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      harness.requestShutdown('happier-cli');
      await run?.catch(() => undefined);
      exitSpy.mockRestore();
    }
  });

  it('recovers daemon journals before staging exact orphan terminal evidence after machine sync', async () => {
    harness.setAutoShutdownAfterAutomationStart(false);
    let run: Promise<void> | null = null;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    try {
      const reattachModule = await import('./sessions/reattachFromMarkers');
      vi.mocked(reattachModule.reattachTrackedSessionsFromMarkers).mockResolvedValueOnce({
        inventoryReliable: true,
        orphanedDeadDaemonSessions: [
          {
            sessionId: 'sess-orphaned-6480',
            trackingKey: legacyPidSessionTrackingKey(6480), pid: 6480,
            activeTurnId: 'turn-exact-orphan',
          },
        ],
        connectedServiceRestartIntents: [],
      });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await vi.waitFor(() => expect(harness.apiMachine.enqueueDaemonTerminalExactTurnEnd).toHaveBeenCalledWith({
        v: 1,
        sessionId: 'sess-orphaned-6480',
        mutationId: expect.stringMatching(/^daemon-observed-exit:/),
        action: 'fail',
        issue: expect.objectContaining({ code: 'session_host_lost' }),
        turnId: 'turn-exact-orphan',
        observedAt: expect.any(Number),
      }), startupWait);
      expect(harness.apiMachine.recoverDaemonTerminalSessionMutationJournals)
        .toHaveBeenCalledBefore(harness.apiMachine.enqueueDaemonTerminalExactTurnEnd);
      expect(harness.apiMachine.captureMachineSessionTerminal).toHaveBeenCalledBefore(
        harness.apiMachine.enqueueDaemonTerminalExactTurnEnd,
      );
    } finally {
      harness.requestShutdown('happier-cli');
      await run;
      exitSpy.mockRestore();
    }
  });

  it('does not leak bearer tokens when machine registration fails', async () => {
    vi.useRealTimers();

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    let run: Promise<void> | null = null;
    try {
      const leakedBearer = 'Bearer super-secret-token';

      const { ensureMachineRegistered } = await import('@/api/machine/ensureMachineRegistered');
      vi.mocked(ensureMachineRegistered).mockRejectedValueOnce({
        isAxiosError: true,
        name: 'AxiosError',
        message: 'Request failed with status code 401',
        response: { status: 401 },
        config: {
          method: 'post',
          url: 'http://127.0.0.1:3009/v1/machines',
          headers: { Authorization: leakedBearer },
        },
      });

      const { logger } = await import('@/ui/logger');
      const warnMock = vi.spyOn(logger, 'warn');
      const debugMock = vi.spyOn(logger, 'debug');
      const { startDaemon } = await import('./startDaemon');

      run = startDaemon();
      await vi.waitFor(() => {
        expect(warnMock).toHaveBeenCalledWith(
          expect.stringContaining('Machine registration rejected'),
          expect.anything(),
        );
      }, startupWait);

      const serialized = JSON.stringify([...warnMock.mock.calls, ...debugMock.mock.calls]);
      expect(serialized).not.toContain(leakedBearer);
    } finally {
      harness.requestShutdown('happier-cli');
      await run;
      exitSpy.mockRestore();
    }
  });

  it('pauses daemon background loops until machine connectivity is online and resumes them afterwards', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    harness.setAutoShutdownAfterAutomationStart(false);

    let run: Promise<void> | null = null;
    try {
      const { startDaemon } = await import('./startDaemon');

      run = startDaemon();
      await vi.waitFor(() => {
        expect(harness.apiMachine.connect).toHaveBeenCalledTimes(1);
        expect(harness.startAutomationWorker).toHaveBeenCalledTimes(1);
      }, startupWait);

      harness.emitMachineConnectionState({
        phase: 'idle',
        reason: null,
        attempt: 0,
        nextRetryAt: null,
        lastConnectedAt: null,
        lastDisconnectedAt: null,
        lastErrorMessage: null,
      });

      await vi.waitFor(() => expect(harness.automationWorkerPause).toHaveBeenCalledOnce());

      harness.emitMachineConnectionState({
        phase: 'online',
        reason: 'initial_connect',
        attempt: 0,
        nextRetryAt: null,
        lastConnectedAt: Date.now(),
        lastDisconnectedAt: null,
        lastErrorMessage: null,
      });

      await vi.waitFor(() => expect(harness.automationWorkerResume).toHaveBeenCalledOnce());
      // Provider account-usage persistence pauses a key after repeated failures and
      // keeps its unchanged payload. Reconnect must resubmit it, or usage silently
      // stops updating for the rest of the daemon's life.
      await vi.waitFor(() =>
        expect(harness.providerAccountUsagePersistenceFlush).toHaveBeenCalledWith(0), startupWait);

    } finally {
      harness.requestShutdown('happier-cli');
      await run;
      exitSpy.mockRestore();
    }
  });

  it('drains queued provider usage for a tracked requester Session on graceful stop', async () => {
    const { default: axios } = await import('axios');
    const { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } = await import('@happier-dev/protocol');
    const { QualifiedProviderAccountUsageWriteV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
    const { normalizeAcquiredProviderAccountUsageSnapshot } = await import('./connectedServices/accountUsage/acquiredSnapshot');
    const { createProviderAccountUsagePersistenceScheduler } = await import('./connectedServices/accountUsage/persistence');
    const { createAccountEncryptionCurrentnessRequestFixture } = await import('@/testkit/backends/sessionFixtures');
    const { reattachTrackedSessionsFromMarkers } = await import('./sessions/reattachFromMarkers');
    const { startDaemon } = await import('./startDaemon');
    const { machineId } = harness.createDaemonAuthResult();
    const requesterCredentials = { token: 'requester-usage-token', encryption: null };
    const homeResponse = createDeferred<void>();
    const drainStarted = createDeferred<void>();
    const started: string[] = [];
    const written: Array<{ accountId: string; authorization: unknown }> = [];
    const otherRequests = axios.getAdapter(axios.defaults.adapter);
    axios.defaults.adapter = async config => {
      const path = new URL(config.url ?? '', config.baseURL).pathname;
      if (config.method === 'post' && path === '/v4/connect/qualified/provider-account-usage') {
        const accountId = QualifiedProviderAccountUsageWriteV4Schema.parse(JSON.parse(config.data)).source.ref.accountId;
        started.push(accountId);
        await homeResponse.promise;
        if (config.signal?.aborted) throw new axios.CanceledError();
        written.push({ accountId, authorization: config.headers.get('Authorization') });
        return { config, headers: {}, statusText: 'fixture', status: 200, data: { success: true, source: { status: 'linked' } } };
      }
      return await otherRequests(config);
    };

    harness.setAutoShutdownAfterAutomationStart(false);
    let writtenAtExit: typeof written = [];
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      writtenAtExit = [...written];
    }) as never);
    const run = startDaemon();
    let scheduler: ProviderAccountUsagePersistenceScheduler | undefined;
    try {
      await vi.waitFor(() => expect(harness.startAutomationWorker).toHaveBeenCalledOnce(), startupWait);
      scheduler = createProviderAccountUsagePersistenceScheduler({
        credentials: requesterCredentials, now: Date.now,
        currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(requesterCredentials),
      });
      const trackedSessions = vi.mocked(reattachTrackedSessionsFromMarkers).mock.calls[0]?.[0].trackedSessionsByKey;
      if (!trackedSessions) throw new Error('Daemon did not initialize tracked Session custody');
      const trackingKey = mintSessionTrackingKey();
      const sessionId = 'requester-usage-session';
      const attribution = { v: 1, serverId: 'default', accountId: 'requester-account', machineId, installationId: 'requester-installation' } as const;
      // The real custody resolver reads an already authenticated requester Session. The fixture
      // supplies the earlier runner startup and stands in for its Home currentness observation.
      const requesterContext = {
        bootstrap: { attribution, getBoundSessionId: () => sessionId, credentials: requesterCredentials },
        isCurrent: async () => true,
        providerAccountUsagePersistence: scheduler,
      } as unknown as RequesterSessionRuntimeContext;
      trackedSessions.set(trackingKey, { trackingKey, pid: process.pid, startedBy: 'daemon', happySessionId: sessionId,
        requesterWorkAttributionV1: attribution, requesterSessionRuntimeContext: requesterContext });

      const flush = scheduler.flush;
      vi.spyOn(scheduler, 'flush').mockImplementation(timeoutMs => {
        if (timeoutMs > 0) drainStarted.resolve();
        return flush(timeoutMs);
      });
      const observedAtMs = Date.now();
      const recordKey = { providerId: 'codex', accountSubjectId: 'provider-account', subjectKind: 'account', quotaScope: 'account' } as const;
      const snapshot = normalizeAcquiredProviderAccountUsageSnapshot(ProviderAccountUsageSnapshotV1Schema.parse({
        v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'codex',
        accountSubject: { kind: 'providerSubject', id: 'provider-account' }, observedAtMs, fetchedAtMs: observedAtMs,
        staleAfterMs: 300_000, source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data', meters: [],
      }), { kind: 'acquired', acquiredAtMs: observedAtMs });
      const accountIds = ['first', 'second', 'queued'];
      for (const accountId of accountIds) {
        await expect(scheduler.recordInBandSnapshot(snapshot, { targets: [{
          source: { ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId }, bindingKind: 'account' },
          expectedCredentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', expectedConfigurationRevision: 'cfg-current',
        }] })).resolves.toMatchObject({ status: 'enqueued' });
      }
      await vi.waitFor(() => expect([...started].sort()).toEqual(['first', 'second']));

      harness.requestShutdown('happier-cli');
      await Promise.race([drainStarted.promise, run]);
      homeResponse.resolve();
      await run;

      expect(exitSpy).toHaveBeenCalledWith(0);
      expect(writtenAtExit).toHaveLength(accountIds.length);
      expect(writtenAtExit).toEqual(expect.arrayContaining(accountIds.map(accountId => ({ accountId, authorization: `Bearer ${requesterCredentials.token}` }))));
    } finally {
      homeResponse.resolve();
      harness.requestShutdown('happier-cli');
      await run.catch(() => undefined);
      scheduler?.dispose();
      exitSpy.mockRestore();
    }
  }, 30_000);

  it('warms authenticated Account Settings without blocking plugin runtime initialization', async () => {
    harness.setAutoShutdownAfterAutomationStart(false);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const deferredWarm = createDeferred<boolean>();
    const bootstrapCredentials = Object.freeze({
      token: harness.daemonCredentialToken,
      encryption: {
        type: 'dataKey' as const,
        publicKey: new Uint8Array(32).fill(1),
        machineKey: new Uint8Array(32).fill(2),
      },
    });
    const warmParams: { current: Readonly<{ credentials: unknown }> | null } = { current: null };
    const warmActiveAccountSettingsSnapshotBestEffort = vi.fn((params: Readonly<{ credentials: unknown }>) => {
      warmParams.current = params;
      return deferredWarm.promise;
    });
    const pluginRuntimeOwnerParams: { current: Readonly<Record<string, unknown>> | null } = { current: null };
    const pluginRuntimeInitialize = vi.fn(async () => {
      const onInitialRegistryPublished = pluginRuntimeOwnerParams.current
        ?.onInitialRegistryPublished as (() => void) | undefined;
      onInitialRegistryPublished?.();
    });
    const pluginChangeService = {
      requestPluginChange: vi.fn(),
      decidePluginChange: vi.fn(),
      shutdown: vi.fn(async () => {}),
      quiesceForHandoff: vi.fn(async () => ({ resume: vi.fn() })),
      isQuiescing: () => false,
      runHardRevocationCurrentnessChange: vi.fn(),
    };
    const createDaemonPluginRuntimeOwner = vi.fn((params: Readonly<Record<string, unknown>>) => {
      pluginRuntimeOwnerParams.current = params;
      return {
        changeService: pluginChangeService,
        initialize: pluginRuntimeInitialize,
        recoverAccountCensusAfterConnect: vi.fn(async () => {}),
        reportCurrentAvailability: vi.fn(),
        readCatalog: vi.fn(async () => []),
      };
    });

    vi.doMock('@/settings/accountSettings/warmActiveAccountSettingsSnapshot', () => ({
      warmActiveAccountSettingsSnapshotBestEffort,
    }));
    vi.doMock('@/plugins/daemon/runtimeOwner', async (importOriginal) => ({
      ...await importOriginal<typeof import('@/plugins/daemon/runtimeOwner')>(),
      createDaemonPluginRuntimeOwner,
    }));

    let run: Promise<void> | null = null;
    try {
      harness.authAndPrepareDaemonMachineIfNeeded.mockResolvedValueOnce({
        credentials: bootstrapCredentials,
        machineId: 'machine-automation',
      });
      const { startDaemon } = await import('./startDaemon');

      run = startDaemon();
      await vi.waitFor(() => {
        expect(warmParams.current?.credentials).toBe(bootstrapCredentials);
      });
      await vi.waitFor(() => {
        expect(createDaemonPluginRuntimeOwner).toHaveBeenCalledOnce();
        expect(pluginRuntimeInitialize).toHaveBeenCalledOnce();
      });
      expect(typeof pluginRuntimeOwnerParams.current?.openWorktreeCheckout).toBe('function');
    } finally {
      deferredWarm.resolve(false);
      harness.requestShutdown('happier-cli');
      await run?.catch(() => undefined);
      vi.doUnmock('@/settings/accountSettings/warmActiveAccountSettingsSnapshot');
      vi.doUnmock('@/plugins/daemon/runtimeOwner');
      exitSpy.mockRestore();
    }
  });

  // G12 / L3-5: the composition-boundary proof. The handler-level test at
  // `src/rpc/handlers/executionRuns/peerMediationObservabilityDispatch.test.ts` calls the installer
  // directly with a hand-written `api` stub, so deleting the real call in `startDaemon` left it
  // green. This case boots the real `startDaemon` and fails when that call is removed.
  it('publishes the peer-mediation observability read-path context from the daemon credential subject', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    let run: Promise<void> | null = null;
    try {
      const { startDaemon } = await import('./startDaemon');

      run = startDaemon();
      await vi.waitFor(() => {
        expect(harness.startAutomationWorker).toHaveBeenCalledTimes(1);
      }, { timeout: 240_000 });

      expect(harness.setPeerMediationObservabilityRuntimeActionContextProvider).toHaveBeenCalledTimes(1);
      const publishContext = harness.setPeerMediationObservabilityRuntimeActionContextProvider.mock.calls[0]?.[0] as
        | (() => Readonly<{ store: { snapshot: unknown }; accountId: string; machineId: string }> | null)
        | undefined;
      expect(publishContext).toBeTypeOf('function');

      // The published scope is derived from the live credential subject and the registered machine,
      // and it carries the SAME store the daemon's relay write-path emits into.
      const context = publishContext?.() ?? null;
      expect(context).toMatchObject({
        accountId: harness.daemonCredentialAccountId,
        machineId: 'machine-automation',
      });
      expect(typeof context?.store.snapshot).toBe('function');
    } finally {
      harness.requestShutdown('happier-cli');
      await run?.catch(() => undefined);
      exitSpy.mockRestore();
    }
  });
});
