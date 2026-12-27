import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { resolveConnectedServiceGroupHomeDir } from '@/daemon/connectedServices/homes/resolveConnectedServiceHomeDir';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

type ShutdownSource = 'happier-app' | 'happier-cli' | 'os-signal' | 'exception';
type BuildHappyCliSubprocessLaunchSpec = typeof import('@/utils/spawnHappyCLI').buildHappyCliSubprocessLaunchSpec;
type ReattachTrackedSessionsFromMarkers = typeof import('./sessions/reattachFromMarkers').reattachTrackedSessionsFromMarkers;
const loggerDebug = vi.hoisted(() => vi.fn());
const loggerWarn = vi.hoisted(() => vi.fn());
const { spawnChildProcess } = vi.hoisted(() => ({
  spawnChildProcess: vi.fn(() => ({
    pid: 12345,
    stdout: null,
    stderr: null,
    on: vi.fn(),
  })),
}));

const harness = vi.hoisted(() => {
  let resolveShutdown: ((value: { source: ShutdownSource; errorMessage?: string }) => void) | null = null;
  let requestShutdownRef: ((source: ShutdownSource, errorMessage?: string) => void) | null = null;
  let spawnSessionRef: ((options: any) => Promise<any>) | null = null;
  let beforeShutdownRef: (() => Promise<void>) | null = null;
  let machineConnectionStateListener: ((state: any) => void) | null = null;
  const credentials = {
    token: 'token-daemon',
    encryption: {
      type: 'dataKey' as const,
      publicKey: new Uint8Array(32).fill(1),
      machineKey: new Uint8Array(32).fill(2),
    },
  };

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

  const apiMachine = {
    setRPCHandlers: vi.fn(() => ({
      externalSessionPluginAdmissionOwner: undefined,
    })),
    getPeerMediationMachineRpcHandlerManager: vi.fn(() => ({
      invokeLocal: vi.fn(async () => ({ ok: true })),
    })),
    registerLocalServicesRoutes: vi.fn(),
    registerBrowserControlRoutes: vi.fn(),
    registerBrowserContextRoutes: vi.fn(),
    registerBrowserDiagnosticsRoutes: vi.fn(),
    registerBrowserRecordingRoutes: vi.fn(),
    registerSimulatorPreviewRoutes: vi.fn(),
    registerConnectedAccountDaemonRuntime: vi.fn(),
    registerConnectedAccountPurposeBindingRuntime: vi.fn(),
    registerLiveStreamRelayRoutes: vi.fn(),
    onUpdate: vi.fn(() => () => {}),
    onAccountSettingsVersionHint: vi.fn(() => () => {}),
    onPendingSessionActivationHint: vi.fn(() => () => {}),
    onConnectedServicesProjection: vi.fn(() => () => {}),
    onConnectionStateChange: vi.fn((listener: (state: any) => void) => {
      machineConnectionStateListener = listener;
      return () => {
        if (machineConnectionStateListener === listener) {
          machineConnectionStateListener = null;
        }
      };
    }),
    connect: vi.fn((params?: { onConnect?: () => void | Promise<void> }) => {
      void params?.onConnect?.();
    }),
    updateMachineMetadata: vi.fn(async () => {}),
    updateDaemonState: vi.fn(async () => {}),
    awaitPendingRpcRequests: vi.fn(async () => {}),
    shutdown: vi.fn(),
    onPeerTcpTunnelRelayEnvelope: vi.fn(() => () => {}),
    sendPeerTcpTunnelRelayEnvelope: vi.fn(),
    onMachineLiveStreamRelayEnvelope: vi.fn(() => () => {}),
    sendMachineLiveStreamRelayEnvelope: vi.fn(),
    emitExternalSessionTranscriptUpdate: vi.fn(),
    executeExternalSessionHistoricalImportCommand: vi.fn(async () => ({ ok: true })),
  };

  return {
    apiMachine,
    realMachineClient: false,
    credentials,
    createDaemonShutdownController,
    requestShutdown: (source: ShutdownSource) => requestShutdownRef?.(source),
    setSpawnSession: (fn: (options: any) => Promise<any>) => {
      spawnSessionRef = fn;
    },
    getSpawnSession: () => spawnSessionRef,
    setBeforeShutdown: (fn: () => Promise<void>) => {
      beforeShutdownRef = fn;
    },
    getBeforeShutdown: () => beforeShutdownRef,
    resetControlRefs: () => {
      spawnSessionRef = null;
      beforeShutdownRef = null;
    },
  };
});

vi.mock('@/api/api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/api/api')>();
  const { createApiMachineTransportFixture } = await import('@/testkit/apiMachineTransport');
  Object.assign(harness.apiMachine, { ...createApiMachineTransportFixture(), ...harness.apiMachine });
  return {
    ...actual,
    ApiClient: {
      create: vi.fn(async (credentials: Parameters<typeof actual.ApiClient.create>[0]) => {
        const api = await actual.ApiClient.create(credentials);
        const createMachine = api.machineSyncClient.bind(api);
        return Object.assign(api, {
          machineSyncClient: vi.fn((...args: Parameters<typeof createMachine>) =>
            harness.realMachineClient ? Object.assign(createMachine(...args), harness.apiMachine) : harness.apiMachine),
          getAccountEncryptionMode: vi.fn(async () => 'plain'),
          getConnectedServiceAuthGroup: vi.fn(async () => null),
        });
      }),
    },
  };
});

vi.mock('@/api/machine/ensureMachineRegistered', () => ({
  ensureMachineRegistered: vi.fn(async ({ machineId }: { machineId: string }) => ({
    machineId,
    didRotateMachineId: false,
    machine: {
      id: machineId,
      encryptionMode: 'plain' as const,
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
    },
  })),
}));

vi.mock('@happier-dev/cli-common/tailscale', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/tailscale')>(),
  runTailscaleStatusJson: vi.fn(async () => {
    throw new Error('tailscale unavailable in daemon test');
  }),
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: loggerDebug,
    debugLargeJson: vi.fn(),
    info: vi.fn(),
    infoFile: vi.fn(),
    warn: loggerWarn,
    warnLocalFile: loggerWarn,
    error: loggerDebug,
    flushSync: vi.fn(),
    logFilePath: '/tmp/happier-daemon.log',
  },
}));

vi.mock('@/ui/auth', () => ({
  authAndPrepareDaemonMachineIfNeeded: vi.fn(async () => ({
    credentials: harness.credentials,
    machineId: 'machine-1',
  })),
}));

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

vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return {
    ...actual,
    configuration: {
      ...actual.configuration,
      activeServerId: 'default',
      currentCliVersion: '0.0.0-test',
      publicReleaseRing: 'publicdev',
      serverUrl: 'http://localhost:9999',
      apiServerUrl: 'http://127.0.0.1:1',
      webappUrl: 'http://localhost:3000',
      daemonSpawnExistingSessionWaitForExitMs: 5_000,
      daemonSpawnExistingSessionWaitForExitPollIntervalMs: 50,
      daemonStopSessionWaitForExitMs: 15_000,
      daemonStopSessionWaitForExitPollIntervalMs: 100,
    },
  };
});


vi.mock('@/ui/doctor', () => ({
  getEnvironmentInfo: vi.fn(() => ({})),
}));

const spawnHappyCLI = vi.hoisted(() => vi.fn((argv: string[], _opts?: unknown, _launchOptions?: unknown) => ({
  pid: 12345,
  stdout: null,
  stderr: null,
  on: vi.fn(),
})));

const sessionRespawnManagerCapture = vi.hoisted(() => ({
  createSessionRunnerRespawnManager: vi.fn<(params: { enabled: boolean }) => void>(),
}));

const reattachTrackedSessionsFromMarkersMock = vi.hoisted(() => vi.fn<ReattachTrackedSessionsFromMarkers>(async () => ({
  inventoryReliable: true,
  orphanedDeadDaemonSessions: [],
  connectedServiceRestartIntents: [],
})));
const ensureSessionMachineAccessKeyBindingMock = vi.hoisted(() => vi.fn<typeof import('@/api/session/ensureSessionMachineAccessKeyBinding').ensureSessionMachineAccessKeyBinding>(async () => {}));
const fetchAccountEncryptionCurrentnessMock = vi.hoisted(() => vi.fn(async () => ({
  mode: 'plain' as const,
  version: 1,
  signingKeyFingerprint: null,
  contentKeyFingerprint: null,
  updatedAt: 1,
})));

const buildHappyCliSubprocessLaunchSpecMock = vi.hoisted(
  () => vi.fn<BuildHappyCliSubprocessLaunchSpec>(),
);

const dispatchDaemonSpawnHookEventMock = vi.hoisted(() => vi.fn(async ({ event }: { event: { eventId: string } }) => ({
  eventId: event.eventId,
  matchedHandlerCount: 0,
  outcomes: [],
  aggregate: event.eventId === 'agent.spawnEnv.augment'
    ? { executionKind: 'augment', result: {} }
    : { executionKind: 'decide', result: { allowed: true } },
})));

vi.mock('@/utils/spawnHappyCLI', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/spawnHappyCLI')>()),
  buildHappyCliSubprocessLaunchSpec: buildHappyCliSubprocessLaunchSpecMock,
  buildHappyCliSubprocessInvocation: vi.fn((args: string[]) => ({
    runtime: 'node',
    argv: ['/tmp/happier-runtime', ...args],
  })),
  resolveHappyCliSubprocessRuntimeDecision: vi.fn(() => ({
    runtime: 'node',
    argvPrefix: ['/tmp/happier-runtime'],
  })),
  pruneHappyCliRunnerSnapshots: vi.fn(),
  spawnHappyCLI,
}));

vi.mock('@/plugins/runtime/hooks/execution/dispatchDaemonSpawnHookEvent', () => ({
  dispatchDaemonSpawnHookEvent: dispatchDaemonSpawnHookEventMock,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: spawnChildProcess,
  };
});

vi.mock('./processSupervision/sessionRunnerRespawn', async importOriginal => {
  const actual = await importOriginal<typeof import('./processSupervision/sessionRunnerRespawn')>();
  return {
    ...actual,
    createSessionRunnerRespawnManager: (params: Parameters<typeof actual.createSessionRunnerRespawnManager>[0]) => {
      sessionRespawnManagerCapture.createSessionRunnerRespawnManager(params);
      return actual.createSessionRunnerRespawnManager(params);
    },
  };
});

vi.mock('@/session/runtime/catalogHooks', () => ({
  getVendorResumeSupport: vi.fn(async () => () => true),
}));

vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  writeDaemonState: vi.fn(),
  writeDaemonStateForLockOwner: vi.fn(() => true),
  clearDaemonStateForLockOwner: vi.fn(() => true),
  clearDaemonStateForTestTeardown: vi.fn(async () => {}),
  acquireDaemonLock: vi.fn(async () => ({ release: vi.fn(async () => {}) })),
  releaseDaemonLock: vi.fn(async () => {}),
  readCredentials: vi.fn(async () => harness.credentials),
  readStoredCredentials: vi.fn(async () => harness.credentials),
  readSettings: vi.fn(async () => ({})),
}));

vi.mock('./controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('./controlClient')>(),
  cleanupDaemonState: vi.fn(async () => {}),
  stopDaemon: vi.fn(async () => {}),
  // The daemon's SSH-tunnel system-task wiring (unrelated to spawn/resume) binds these
  // control-client functions when the live system-tasks runner is constructed during daemon
  // startup. Provide no-ops so the suite loads; this test exercises session spawn/resume only
  // and never drives SSH tunnels, so SSH behavior is intentionally left untouched.
  ensureDaemonSshTunnel: vi.fn(async () => ({ error: 'ssh_tunnel_unavailable_in_test' })),
  listDaemonSshTunnels: vi.fn(async () => ({ error: 'ssh_tunnel_unavailable_in_test' })),
  releaseDaemonSshTunnel: vi.fn(async () => ({ error: 'ssh_tunnel_unavailable_in_test' })),
  stopDaemonSshTunnel: vi.fn(async () => ({ error: 'ssh_tunnel_unavailable_in_test' })),
}));

vi.mock('./controlServer', () => ({
  startDaemonControlServer: vi.fn(async ({
    spawnSession,
    beforeShutdown,
  }: {
    spawnSession: (options: any) => Promise<any>;
    beforeShutdown?: () => Promise<void>;
  }) => {
    harness.setSpawnSession(spawnSession);
    if (beforeShutdown) {
      harness.setBeforeShutdown(beforeShutdown);
    }
    return {
      port: 43210,
      stop: vi.fn(async () => {}),
    };
  }),
}));

vi.mock('./sessions/reattachFromMarkers', async (importOriginal) => ({
  ...await importOriginal<typeof import('./sessions/reattachFromMarkers')>(),
  reattachTrackedSessionsFromMarkers: reattachTrackedSessionsFromMarkersMock,
}));

vi.mock('@/api/session/ensureSessionMachineAccessKeyBinding', () => ({
  ensureSessionMachineAccessKeyBinding: ensureSessionMachineAccessKeyBindingMock,
}));

vi.mock('@/api/client/connectedServiceCredentialApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/client/connectedServiceCredentialApi')>(),
  fetchAccountEncryptionCurrentness: fetchAccountEncryptionCurrentnessMock,
}));

vi.mock('./sessions/onHappySessionWebhook', async (importOriginal) => ({
  ...await importOriginal<typeof import('./sessions/onHappySessionWebhook')>(),
  createOnHappySessionWebhook: vi.fn(() => vi.fn()),
}));

vi.mock('./sessions/isSessionRunnerActive', () => ({
  isSessionRunnerActive: vi.fn(async () => false),
}));

vi.mock('./lifecycle/heartbeat', () => ({
  startDaemonHeartbeatLoop: vi.fn(() => setInterval(() => {}, 60_000)),
}));

vi.mock('@/integrations/tmux', () => ({
  selectPreferredTmuxSessionName: vi.fn(),
  TmuxUtilities: {},
  isTmuxAvailable: vi.fn(async () => false),
}));

vi.mock('./lifecycle/shutdown', () => ({
  createDaemonShutdownController: harness.createDaemonShutdownController,
}));

vi.mock('./startup/waitForAuthConfig', () => ({
  resolveWaitForAuthConfig: vi.fn(() => ({
    waitForAuthEnabled: false,
    waitForAuthTimeoutMs: 0,
  })),
}));

vi.mock('./startup/waitForInitialCredentials', () => ({
  waitForInitialCredentials: vi.fn(async () => ({
    action: 'continue',
    daemonLockHandle: { release: vi.fn(async () => {}) },
  })),
}));

vi.mock('@/daemon/ownership/evaluateCurrentDaemonOwner', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/ownership/evaluateCurrentDaemonOwner')>(),
  evaluateCurrentDaemonOwner: vi.fn(async () => ({ kind: 'none' })),
}));

vi.mock('@/daemon/ownership/daemonServiceInventory', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/ownership/daemonServiceInventory')>(),
  evaluateDaemonStartupServiceConflict: vi.fn(async () => ({ kind: 'ok' })),
  renderDaemonInstalledServiceConflict: vi.fn(() => ({ title: 'service-conflict', lines: [] })),
}));

vi.mock('./automation/automationWorker', () => ({
  startAutomationWorker: vi.fn(() => ({
    stop: vi.fn(),
    refreshAssignments: vi.fn(async () => {}),
    catchUp: vi.fn(async () => {}),
    handleServerUpdate: vi.fn(),
  })),
}));

vi.mock('./memory/memoryWorker', () => ({
  startMemoryWorker: vi.fn(() => ({
    stop: vi.fn(),
  })),
}));

vi.mock('./voiceInference/voiceInferenceWorker', () => ({
  startVoiceInferenceWorker: vi.fn(async () => null),
}));

vi.mock('./shutdownPolicy', () => ({
  getDaemonShutdownExitCode: vi.fn(() => 0),
  getDaemonShutdownWatchdogTimeoutMs: vi.fn(() => 10_000),
}));

vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionsPage: vi.fn(async () => ({
    sessions: [],
    nextCursor: null,
    hasNext: false,
  })),
  fetchSessionByIdCompat: vi.fn(async () =>
    createSessionRecordFixture({
      id: 'sess_plain',
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'codex', codexSessionId: 'vendor-plain-1', path: '/tmp' }),
      dataEncryptionKey: null,
    }),
  ),
}));

vi.mock('./machine/metadata', async (importOriginal) => ({
  ...await importOriginal<typeof import('./machine/metadata')>(),
  getPreferredHostName: vi.fn(async () => 'host.local'),
  initialMachineMetadata: {},
}));

vi.mock('./connectedServices/quotas/resolveConnectedServicesQuotasDaemonEnabled', () => ({
  resolveConnectedServicesQuotasDaemonEnabled: vi.fn(async () => false),
}));

async function waitForSpawnSession(): Promise<NonNullable<ReturnType<typeof harness.getSpawnSession>>> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const spawnSession = harness.getSpawnSession();
    if (spawnSession) return spawnSession;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const fatalLog = loggerDebug.mock.calls.find(([message]) =>
    typeof message === 'string' && message.includes('[FATAL]'));
  throw new Error(fatalLog
    ? `Expected spawnSession to be registered; daemon startup failed: ${JSON.stringify(fatalLog[1])}`
    : 'Expected spawnSession to be registered');
}

async function waitForRespawnManagerCreation(): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (sessionRespawnManagerCapture.createSessionRunnerRespawnManager.mock.calls.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const fatalLog = loggerDebug.mock.calls.find(([message]) =>
    typeof message === 'string' && message.includes('[FATAL]'));
  throw new Error(
    fatalLog
      ? `Expected session respawn manager to be created; daemon startup failed: ${JSON.stringify(fatalLog[1])}`
      : 'Expected session respawn manager to be created',
  );
}

describe('startDaemon startup wiring (integration)', () => {
  beforeEach(async () => {
    await updateMachineRegistration(() => ({ machineId: 'machine-1' }));
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    harness.resetControlRefs();
    harness.realMachineClient = false;
    harness.apiMachine.setRPCHandlers.mockClear();
    harness.apiMachine.awaitPendingRpcRequests.mockClear();
    harness.apiMachine.awaitPendingRpcRequests.mockImplementation(async () => {});
    spawnHappyCLI.mockClear();
    spawnChildProcess.mockClear();
    reattachTrackedSessionsFromMarkersMock.mockReset();
    reattachTrackedSessionsFromMarkersMock.mockImplementation(async () => ({
      inventoryReliable: true,
      orphanedDeadDaemonSessions: [],
      connectedServiceRestartIntents: [],
    }));
    ensureSessionMachineAccessKeyBindingMock.mockReset();
    ensureSessionMachineAccessKeyBindingMock.mockResolvedValue(undefined);
    fetchAccountEncryptionCurrentnessMock.mockReset();
    fetchAccountEncryptionCurrentnessMock.mockResolvedValue({
      mode: 'plain',
      version: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      updatedAt: 1,
    });
    buildHappyCliSubprocessLaunchSpecMock.mockReset();
    delete process.env.HAPPIER_DAEMON_STARTUP_SOURCE;
    delete process.env.HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED;
    sessionRespawnManagerCapture.createSessionRunnerRespawnManager.mockClear();
    loggerDebug.mockClear();
    loggerWarn.mockClear();
  });

  it('binds startup-reattached live sessions to the daemon final machine identity', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    harness.realMachineClient = true;
    let run: Promise<void> | null = null;
    const requests: string[] = [];
    const server = createServer((request, response) => {
      if (!request.url?.startsWith('/v1/access-keys/')) {
        response.writeHead(404);
        response.end();
        return;
      }
      requests.push(`${request.method} ${request.url}`);
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ accessKey: request.method === 'POST' ? 'bound' : null }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback listener');
    const { publishServerHttpRuntimeOrigin } = await import('@/api/client/serverHttpBaseUrl');
    const release = publishServerHttpRuntimeOrigin(`http://127.0.0.1:${address.port}`, 'iroh');
    const realBinding = await vi.importActual<typeof import('@/api/session/ensureSessionMachineAccessKeyBinding')>(
      '@/api/session/ensureSessionMachineAccessKeyBinding',
    );
    ensureSessionMachineAccessKeyBindingMock.mockImplementation(realBinding.ensureSessionMachineAccessKeyBinding);

    try {
      reattachTrackedSessionsFromMarkersMock.mockImplementation(async ({ trackedSessionsByKey }) => {
        trackedSessionsByKey.set(legacyPidSessionTrackingKey(7788), {
          trackingKey: legacyPidSessionTrackingKey(7788), pid: 7788,
          startedBy: 'daemon',
          happySessionId: 'session-reattached-control',
          reattachedFromDiskMarker: true,
        });
        return {
          inventoryReliable: true,
          orphanedDeadDaemonSessions: [],
          recoveredLiveSessionIds: ['session-reattached-control'],
          connectedServiceRestartIntents: [],
        };
      });

      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();

      await vi.waitFor(() => {
        const registrationFailure = loggerWarn.mock.calls.find(([message]) =>
          typeof message === 'string' && (message.includes('Machine registration rejected')
            || message.includes('Machine registration unavailable')));
        if (registrationFailure) {
          const details: unknown = registrationFailure[1];
          const error = typeof details === 'object' && details !== null && 'error' in details
            ? details.error : details;
          const message = typeof error === 'object' && error !== null && 'message' in error
            ? String(error.message) : 'registration rejected';
          throw new Error(`Daemon machine bootstrap failed before recovered binding: ${message}`);
        }
        expect(requests).toEqual([
          'GET /v1/access-keys/session-reattached-control/machine-1',
          'POST /v1/access-keys/session-reattached-control/machine-1',
        ]);
      }, { timeout: 30_000 });

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run.catch(() => {});
      }
      if (refreshEnvOriginal === undefined) {
        delete process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      exitSpy.mockRestore();
      release();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it.each([
    { sender: 'keeps automatic resume', policy: 'online_only', guest: false, asked: ['waiting'] },
    { sender: 'left it to an Agent 0.2 started', policy: 'online_only', guest: false, startedBy02: true, asked: ['waiting'] },
    { sender: 'chose Never automatically', policy: 'manual', guest: false, asked: [] },
    { sender: 'is a guest who left no sign-in here', policy: 'online_only', guest: true, asked: [] },
  ])('starts a message that arrived while it ended a living runner after its own restart: the sender $sender', async ({ policy, guest, startedBy02, asked }) => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const originalCredentials = { ...harness.credentials };
    Object.assign(harness.credentials, { encryption: null });
    harness.credentials.token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    harness.realMachineClient = true;
    const { spawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const runner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const runnerEnded = new Promise<void>(resolve => runner.once('exit', () => resolve()));
    const asks: string[] = [];
    // 0.2 recorded no start time, so nothing on disk can carry this end to Home later: Home has to confirm it now.
    let endedAtHome = false;
    if (startedBy02) {
      // The Home's two answers over the Machine socket.
      const { ApiMachineClient } = await import('@/api/apiMachine');
      vi.spyOn(ApiMachineClient.prototype, 'captureMachineSessionTerminal').mockImplementation(async sessionId => ({ v: 1, status: 'captured', sessionId,
        authority: { kind: 'legacy-heartbeat', committedFenceMs: 1 } }));
      vi.spyOn(ApiMachineClient.prototype, 'finalizeMachineSessionTerminal').mockImplementation(async ({ sessionId }) => {
        endedAtHome = true;
        return { v: 1, status: 'closed', sessionId };
      });
    }
    let reads = 0;
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(chunk));
      request.on('end', () => {
        const { pathname } = new URL(request.url ?? '/', 'http://home.test');
        const reply = (body: unknown) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(body)); };
        if (pathname === '/v2/account/settings') return reply({ version: 1, content: { t: 'plain', v: { sessionInactiveResumePolicy: policy } } });
        if (pathname === '/v2/sessions/connected-model') {
          reads += 1;
          return reply({ session: { ...createSessionRecordFixture({ id: 'connected-model', encryptionMode: 'plain', metadata: JSON.stringify({ path: '/tmp' }) }),
            ...(guest ? { share: { accessLevel: 'edit', canApprovePermissions: false } } : {}) } });
        }
        if (pathname === '/v2/sessions/connected-model/pending') return reply({ pendingVersion: 1, pending: [{ localId: 'waiting', status: 'queued',
          deliveryStatus: { status: 'queued' }, requestedAction: { v: 1, kind: 'enqueue' }, createdAt: 10, updatedAt: 10 }] });
        const asked = /^\/v2\/sessions\/connected-model\/pending\/([^/]+)\/action$/u.exec(pathname)?.[1];
        if (request.method === 'PATCH' && asked) {
          // A start is only possible once the old runner is gone.
          expect(runner.exitCode ?? runner.signalCode).not.toBeNull();
          if (startedBy02) expect(endedAtHome).toBe(true);
          expect(JSON.parse(Buffer.concat(chunks).toString())).toMatchObject({ resumeWhenAvailable: true });
          asks.push(asked);
          return reply({ ok: true, didUpdate: true, requestedAction: { v: 1, kind: 'enqueue' } });
        }
        response.writeHead(404);
        response.end();
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback listener');
    const { publishServerHttpRuntimeOrigin } = await import('@/api/client/serverHttpBaseUrl');
    const release = publishServerHttpRuntimeOrigin(`http://127.0.0.1:${address.port}`, 'iroh');
    // Modules loaded by this file's mocks outlive a module reset, so they take the address from the shared configuration.
    const { configuration } = await import('@/configuration');
    const originalApiServerUrl = configuration.apiServerUrl;
    Object.assign(configuration, { apiServerUrl: `http://127.0.0.1:${address.port}` });
    let run: Promise<void> | null = null;
    let removeMarker = async (): Promise<void> => {};
    try {
      const { readProcessIdentityByPid } = await import('./processIdentity');
      const processStartTimeMs = (await readProcessIdentityByPid(runner.pid!))?.processStartTimeMs;
      const trackingKey = legacyPidSessionTrackingKey(runner.pid!);
      const { removeSessionMarker, writeSessionMarker } = await import('./sessionRegistry');
      await writeSessionMarker({ trackingKey, pid: runner.pid!, ...(startedBy02 ? {} : { processStartTimeMs }), happySessionId: 'connected-model', startedBy: 'daemon' });
      removeMarker = () => removeSessionMarker(trackingKey);
      reattachTrackedSessionsFromMarkersMock.mockImplementation(async ({ trackedSessionsByKey }) => {
        trackedSessionsByKey.set(trackingKey, { trackingKey, pid: runner.pid!, startedBy: 'daemon', happySessionId: 'connected-model',
          processStartTimeMs, reattachedFromDiskMarker: true,
          // Its model is reached through an address of the daemon that is gone.
          spawnOptions: { directory: '/tmp', modelSelection: { v: 2, ref: { source: 'connected_account' } } as never },
          ...(guest ? { scopedSessionRequester: { homeServerIdentityId: 'home', attribution: { serverId: 'default', accountId: 'guest',
            machineId: 'machine-1', installationId: 'installation' } } } : {}) });
        return { inventoryReliable: true, orphanedDeadDaemonSessions: [], recoveredLiveSessionIds: ['connected-model'], connectedServiceRestartIntents: [] };
      });
      const { startDaemon } = await import('./startDaemon');
      run = startDaemon();
      await runnerEnded;
      if (asked.length > 0) await vi.waitFor(() => expect(asks).toEqual(asked), { timeout: 60_000 });
      else {
        // The ask follows the finished stop at once.
        const { logger } = await import('@/ui/logger');
        await vi.waitFor(() => expect(vi.mocked(logger.infoFile).mock.calls.map(([message]) => message))
          .toContain('[DAEMON STOP] Physical stop owner completed'), { timeout: 60_000 });
        await new Promise(resolve => setTimeout(resolve, 2_000));
        expect(reads).toBeGreaterThan(0);
        expect(asks).toEqual([]);
      }
    } finally {
      harness.requestShutdown('happier-cli');
      await run?.catch(() => {});
      runner.kill('SIGKILL');
      await removeMarker();
      Object.assign(harness.credentials, originalCredentials);
      exitSpy.mockRestore();
      release();
      Object.assign(configuration, { apiServerUrl: originalApiServerUrl });
      await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
    }
  }, 180_000);

  it('preserves stopped Pool conversation history after a different Account signs into the same Home', async () => {
    const activeServerDir = await createTempDir('happier-stopped-pool-home-');
    const { configuration } = await import('@/configuration');
    const originalConfiguration = {
      activeServerDir: configuration.activeServerDir,
      apiServerUrl: configuration.apiServerUrl,
      serverUrl: configuration.serverUrl,
      daemonLockFile: configuration.daemonLockFile,
      daemonStateFile: configuration.daemonStateFile,
      deviceLocalSecretKeyFile: configuration.deviceLocalSecretKeyFile,
      happyHomeDir: configuration.happyHomeDir,
      privateKeyFile: configuration.privateKeyFile,
      serversDir: configuration.serversDir,
      settingsFile: configuration.settingsFile,
    };
    const previousCredentials = { encryption: null, token: 'token-pool-owner' };
    const nextCredentials = { encryption: null, token: 'token-next-account' };
    const home = resolveConnectedServiceGroupHomeDir({
      activeServerDir, serviceId: 'openai-codex', groupId: 'other-account-pool', agentId: 'codex',
    });
    const historyPath = join(home, 'codex-home', 'sessions', 'conversation.jsonl');
    const history = '{"type":"session_meta","payload":{"id":"retained-conversation"}}\n';
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.stubEnv('HAPPIER_DAEMON_STARTUP_SOURCE', 'background-service');
    vi.stubEnv('HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED', 'false');
    let advertisedToSignedInAccount = false;
    let stoppedPoolReads = 0;
    const server = createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      const path = request.url?.split('?')[0];
      if (path === '/v1/features' || path === '/v1/features/authenticated') {
        if (request.headers.authorization === `Bearer ${nextCredentials.token}`) advertisedToSignedInAccount = true;
        response.end(JSON.stringify({
          features: {},
          capabilities: {
            serverIdentity: { serverIdentityId: 'srv_pool_history' },
            connectedServices: { qualifiedAccounts: { protocolVersion: 4 } },
          },
        }));
        return;
      }
      if (path === '/v4/connect/qualified/group') stoppedPoolReads += 1;
      response.writeHead(404);
      response.end(JSON.stringify({ error: 'connect_group_not_found' }));
    });
    let run: Promise<void> | null = null;
    try {
      await mkdir(dirname(historyPath), { recursive: true });
      await writeFile(historyPath, history);
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected loopback listener');
      const serverUrl = `http://127.0.0.1:${address.port}`;
      Object.assign(configuration, {
        activeServerDir, apiServerUrl: serverUrl, serverUrl, happyHomeDir: activeServerDir,
        daemonLockFile: join(activeServerDir, 'daemon.state.json.lock'),
        daemonStateFile: join(activeServerDir, 'daemon.state.json'),
        deviceLocalSecretKeyFile: join(activeServerDir, 'device-local-secret-key.json'),
        privateKeyFile: join(activeServerDir, 'servers', configuration.activeServerId, 'access.key'),
        serversDir: join(activeServerDir, 'servers'), settingsFile: join(activeServerDir, 'settings.json'),
      });
      const { writeStoredCredentialsForServerId, readStoredCredentialsForServerId, readStoredCredentials, readCredentials, clearDeliberateHomeSignOut } = await import('@/persistence');
      const { signOutActiveHome } = await import('@/cli/commands/auth/retireActiveHomeSignIn');
      const { stopDaemon } = await import('./controlClient');
      const { authAndPrepareDaemonMachineIfNeeded } = await import('@/ui/auth');
      const homeId = configuration.activeServerId;
      await writeStoredCredentialsForServerId(homeId, previousCredentials);
      await expect(readStoredCredentialsForServerId(homeId)).resolves.toMatchObject({ token: previousCredentials.token });
      vi.mocked(stopDaemon).mockResolvedValueOnce({ status: 'stopped', method: 'graceful' });
      await signOutActiveHome(previousCredentials);
      await expect(readStoredCredentialsForServerId(homeId)).resolves.toBeNull();
      await clearDeliberateHomeSignOut(homeId);
      await writeStoredCredentialsForServerId(homeId, nextCredentials);
      const signedIn = await readStoredCredentialsForServerId(homeId);
      if (!signedIn) throw new Error('Expected the new Home sign-in');
      vi.mocked(readStoredCredentials).mockResolvedValue(signedIn);
      vi.mocked(readCredentials).mockResolvedValue(nextCredentials);
      vi.mocked(authAndPrepareDaemonMachineIfNeeded).mockResolvedValue({
        credentials: nextCredentials, machineId: 'machine-1',
      });
      await updateMachineRegistration(() => ({ machineId: 'machine-1' }));
      const { ApiClient } = await import('@/api/api');
      reattachTrackedSessionsFromMarkersMock.mockImplementationOnce(async () => {
        const createdApi = vi.mocked(ApiClient.create).mock.results.at(-1)?.value;
        if (!createdApi) throw new Error('Expected the signed-in API client');
        const snapshot = await (await createdApi).getServerFeaturesSnapshot({ refresh: true });
        expect(snapshot?.status).toBe('ready');
        return { inventoryReliable: true, orphanedDeadDaemonSessions: [], connectedServiceRestartIntents: [] };
      });
      const { startDaemon } = await import('./startDaemon');

      run = startDaemon();
      await Promise.race([
        vi.waitFor(() => expect(harness.getSpawnSession()).not.toBeNull(), { timeout: 45_000 }),
        run.then(() => {
          const diagnostics = [...loggerWarn.mock.calls, ...loggerDebug.mock.calls]
            .slice(-12).map(([message, details]) => ({ message, error: details instanceof Error ? details.message : undefined }));
          throw new Error(`The daemon exited before registering Session ingress: ${JSON.stringify(diagnostics)}`);
        }),
      ]);
      expect(advertisedToSignedInAccount).toBe(true);
      await expect(readFile(historyPath, 'utf8')).resolves.toBe(history);
      expect(stoppedPoolReads).toBe(0);
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run;
      }
      const { readStoredCredentials, readCredentials } = await import('@/persistence');
      const { authAndPrepareDaemonMachineIfNeeded } = await import('@/ui/auth');
      vi.mocked(readStoredCredentials).mockResolvedValue(harness.credentials);
      vi.mocked(readCredentials).mockResolvedValue(harness.credentials);
      vi.mocked(authAndPrepareDaemonMachineIfNeeded).mockResolvedValue({
        credentials: harness.credentials, machineId: 'machine-1',
      });
      Object.assign(configuration, originalConfiguration);
      exitSpy.mockRestore();
      vi.unstubAllEnvs();
      await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
      await removeTempDir(activeServerDir);
    }
  }, 180_000);

  it('enables daemon session runner respawn by default (runner death is non-fatal, adopt-first)', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    delete process.env.HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED;

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      await waitForRespawnManagerCreation();

      expect(sessionRespawnManagerCapture.createSessionRunnerRespawnManager).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: true }),
      );

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      exitSpy.mockRestore();
    }
  });

  it('disables daemon session runner respawn when the opt-out env is set to false', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    process.env.HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED = 'false';

    try {
      const { startDaemon } = await import('./startDaemon');

      const run = startDaemon();
      await new Promise((resolve) => setTimeout(resolve, 0));

      await waitForRespawnManagerCreation();

      expect(sessionRespawnManagerCapture.createSessionRunnerRespawnManager).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: false }),
      );

      harness.requestShutdown('happier-cli');
      await run;
    } finally {
      if (refreshEnvOriginal === undefined) {
        delete process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      delete process.env.HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED;
      exitSpy.mockRestore();
    }
  });

  it('registers a beforeShutdown drain with the control server', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const refreshEnvOriginal = process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED;
    process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED = 'false';
    let run: Promise<void> | null = null;

    try {
      const { startDaemon } = await import('./startDaemon');

      run = startDaemon();
      await waitForSpawnSession();
      expect(harness.getBeforeShutdown()).toBeTypeOf('function');

      harness.requestShutdown('happier-cli');
      await run;
      run = null;
    } finally {
      if (run) {
        harness.requestShutdown('happier-cli');
        await run.catch(() => {});
      }
      if (refreshEnvOriginal === undefined) {
        delete process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED;
      } else {
        process.env.HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED = refreshEnvOriginal;
      }
      exitSpy.mockRestore();
    }
  });
});
