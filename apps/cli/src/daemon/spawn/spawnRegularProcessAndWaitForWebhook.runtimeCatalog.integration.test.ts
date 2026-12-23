import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  ACCOUNT_SECURITY_PATH_V1,
  AccountSecurityGetResponseV1Schema,
  MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1,
  MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1,
  MachineUpdateOperationProtocolCapabilitiesResponseV1Schema,
  SessionMetadataTuplePatchV1Schema,
} from '@happier-dev/protocol';

import type { Metadata } from '@/api/types';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { SPAWN_SESSION_ERROR_CODES } from '@/rpc/handlers/registerSessionHandlers';
import type { TrackedSession } from '../types';
import { createPersistedTakeoverAdmissionWaiter } from './persistedTakeoverAdmission';
import { withTakeoverAdmissionCommitRevalidation } from './spawnCommitRevalidation';
import { withTempDir } from '@/testkit/fs/tempDir';
import { procfsFileHandle } from '@/testkit/process/procfsFileHandle';
import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { listSessionMarkers } from '../sessionRegistry';
import { createOnChildExited } from '../sessions/onChildExited';
import { createSpawnLifecycleCallbacks } from './createSpawnLifecycleCallbacks';
import { persistAcceptedSpawnMarker } from './persistAcceptedSpawnMarker';
import { createSpawnHappyCliEnvScope, withTempHappyCliEntrypoint } from '@/testkit/process/spawnHappyCliHarness';
import { spawnRegularProcessAndWaitForWebhook } from './spawnRegularProcessAndWaitForWebhook';
import { sanitizeNativeAgentSessionBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { SpawnSessionControlErrorResponseSchema, projectSpawnSessionControlErrorResponse } from '@/session/shared/spawnSessionContract';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { routeSpawnModeAndWaitForWebhook } from './routeSpawnModeAndWaitForWebhook';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createDaemonPluginDevelopmentRootsOwner } from '@/plugins/daemon/developmentRoots';
import { resolveBackendExecutionSurfaces } from '@/agent/runtime/registry/engineRegistry';
import { buildAgentCliSessionCommandBuildInput, partitionProviderSessionArgs } from '@/cli/providerSessionArgPartition';
import { parseAndStripTerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { buildPluginHostSessionRuntimeOptions, buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { resolveProviderSessionRuntimePreferences } from '@/session/runtime/catalogHooks';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { prepareRunnerAgentSessionBootstrapForLease } from './prepareAgentRuntimeSessionBridge';
import { createRunnerAgentSessionRuntimeBootstrap } from '@/agent/runtime/session/process/runnerAgentSessionRuntimeSource';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { withHerdrApi } from '@/integrations/herdr/herdrApi.testkit';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { resolveTerminalRequestFromSpawnOptions } from '@/terminal/runtime/terminalConfig';
import { createHerdrClient } from '@/integrations/herdr/client';
import { HERDR_ACTION_TIMEOUT_MS, HERDR_STARTUP_TIMEOUT_MS } from '@/integrations/herdr/runtimeBinary';
import { createHerdrTerminalHostAdapter } from '@/integrations/herdr/adapter';
import { createTerminalAttachmentId, observePublishedTerminalHostAttachments, readTerminalHostAttachmentInfo, readTerminalHostAttachmentState, removeTerminalHostAttachmentInfo, writeTerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { probeSessionRunnerServiceability } from '../sessions/isSessionRunnerActive';
import { resolveDisconnectedTerminalHostResumeGate, resolveTrackedSessionTerminalHostExitCandidate, shouldRetainTrackedTerminalHostExitMarker, superviseDisconnectedTerminalHostCandidate, superviseTrackedOptionalTerminalPresentation } from '../sessions/disconnectedTerminalHostSupervision';
import { startDaemonHeartbeatLoop } from '../lifecycle/heartbeat';
import { retireExactTerminalControlServiceability } from '../sessions/retireTerminalControlServiceability';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { acquireDaemonLock, releaseDaemonLock } from '@/persistence';
import { resolveComparableCliVersion } from '../resolveComparableCliVersion';
import { projectPath } from '@/projectPath';
import { createStopSession } from '../sessions/stopSession';
import { waitForTrackedRunnerProcessesExit } from '../sessions/waitForTrackedRunnerProcessesExit';
import { buildTerminalMetadataFromHostHandle } from '@/terminal/runtime/terminalMetadata';
import { resolveDaemonSessionTerminalPresentation } from '../sessions/resolveTrackedSessionTerminalPresentation';
import { ApiMachineClient } from '@/api/apiMachine';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { PluginError } from '@happier-dev/plugin-sdk';
import { reportSessionRunnerFailure } from '@/cli/resolveSessionRunnerFailureExitCode';
import { ConnectedServicesDefaultUnavailableError } from '@/session/services/spawnConnectedServicesDefaults';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { isSessionSpawnBrokerUnavailable } from '@happier-dev/protocol/spawnSession';
import { activatePendingInactiveSession } from '@/daemon/sessions/activatePendingInactiveSession';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { createDaemonSessionHost } from '../sessionHost/daemonSessionHost';
import {
  legacyPidSessionTrackingKey,
  trackedSessionForSingleSessionProcess,
  trackedSessionsForProcess,
  type ReadonlyTrackedSessionMap,
  type SessionTrackingKey,
  type TrackedSessionMap,
} from '@/daemon/sessions/sessionTrackingKey';

const mocks = vi.hoisted(() => ({
  spawnHappyCLI: vi.fn(),
  writeFile: vi.fn(),
  io: vi.fn(),
}));

vi.mock('socket.io-client', () => ({ io: mocks.io }));

vi.mock('@/utils/spawnHappyCLI', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/spawnHappyCLI')>(),
  // Only child creation is an OS boundary; keep launch-spec selection real.
  spawnHappyCLI: mocks.spawnHappyCLI,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    // The test launches a manual daemon outside the worker's managed jobs slice.
    readFile: (...args: Parameters<typeof actual.readFile>) => args[0] === '/proc/self/cgroup'
      ? Promise.resolve('0::/\n')
      : actual.readFile(...args),
    writeFile: mocks.writeFile,
  };
});

/**
 * Production spawns mint each Session's tracking key. This map also remembers
 * the key every launched process was tracked under, so a test can still
 * address that Session's waiter maps after its tracking entry is gone.
 */
class LaunchRecordingTrackedSessionMap extends Map<SessionTrackingKey, TrackedSession> {
  readonly keyByPid = new Map<number, SessionTrackingKey>();

  override set(key: SessionTrackingKey, tracked: TrackedSession): this {
    this.keyByPid?.set(tracked.pid, key);
    return super.set(key, tracked);
  }
}

function trackedForPid(trackedSessionsByKey: ReadonlyTrackedSessionMap, pid: number): TrackedSession | undefined {
  return trackedSessionForSingleSessionProcess(trackedSessionsByKey, pid);
}

function sessionKeyForPid(params: { trackedSessionsByKey: TrackedSessionMap }, pid: number): SessionTrackingKey {
  const key = trackedForPid(params.trackedSessionsByKey, pid)?.trackingKey
    ?? (params.trackedSessionsByKey instanceof LaunchRecordingTrackedSessionMap ? params.trackedSessionsByKey.keyByPid.get(pid) : undefined);
  if (!key) throw new Error(`No Session was tracked for pid ${pid}`);
  return key;
}

function untrackProcess(params: { trackedSessionsByKey: TrackedSessionMap }, pid: number): void {
  for (const tracked of trackedSessionsForProcess(params.trackedSessionsByKey, pid)) params.trackedSessionsByKey.delete(tracked.trackingKey);
}

function createFakeChildProcess(pid: number) {
  const child = new EventEmitter() as EventEmitter & {
    pid: number;
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
  };
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn(() => true);
  return child;
}

async function spawnDetachedStartupFixture() {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = new Promise<void>(resolve => { child.once('close', () => resolve()); });
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  });
  await once(child, 'spawn');
  if (!child.pid) throw new Error('The startup fixture did not receive a process ID');
  return { child, pid: child.pid };
}

function createParams() {
  return {
    args: ['opencode'],
    directory: '/tmp/happier-project',
    options: { directory: '/tmp/happier-project' },
    trackedSpawnOptions: { directory: '/tmp/happier-project' },
    normalizedExistingSessionId: '',
    effectiveResume: '',
    directoryCreated: false,
    extraEnvForChildWithMessage: {},
    processEnv: {
      PATH: process.env.PATH,
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null',
      XDG_RUNTIME_DIR: '',
      HAPPIER_DAEMON_STARTUP_SOURCE: 'manual',
      HAPPIER_DAEMON_SPAWNED_CHILD_OOM_SCORE_ADJ: '321',
    },
    trackedSessionsByKey: new LaunchRecordingTrackedSessionMap() as TrackedSessionMap,
    spawnAwaiterByKey: new Map(),
    spawnResultResolverByKey: new Map(),
    spawnWebhookTimeoutByKey: new Map(),
    resolveCanonicalTrackedSessionId: vi.fn(() => 'session-1'),
    onChildExited: vi.fn(),
    spawnLifecycleCallbacks: {
      registerConnectedServiceSpawnTarget: vi.fn(),
      registerSpawnResourceCleanupForSession: vi.fn(),
      cleanupSpawnResourcesForSession: vi.fn(async () => true),
      consumeSessionAttachCleanupForSession: vi.fn(),
      cleanupPendingSessionAttach: vi.fn(async () => {}),
      persistAcceptedSpawnMarker:
        vi.fn(async (_tracked: TrackedSession) => {}),
      removeAcceptedSpawnMarkerIfOwned:
        vi.fn(async () => true),
    },
    cleanupSpawnResources: vi.fn(),
    logDebug: vi.fn(),
    warn: vi.fn(),
  } as const;
}

function withCanonicalChildExitOwner(
  params: ReturnType<typeof createParams>,
  removeSessionMarkerFn: NonNullable<Parameters<typeof createOnChildExited>[0]['removeSessionMarkerFn']> = async () => {},
) {
  const onChildExited = createOnChildExited({
    trackedSessionsByKey: params.trackedSessionsByKey,
    spawnResourceCleanupByKey: new Map(),
    sessionAttachCleanupByKey: new Map(),
    getApiMachineForSessions: () => null,
    // Marker IO is the persistent-system boundary; retirement and startup
    // settlement execute through the real canonical owner beneath this spy.
    removeSessionMarkerFn,
  });
  return { ...params, onChildExited: vi.fn(onChildExited) };
}

describe('spawnRegularProcessAndWaitForWebhook', () => {
  let routeRegistryGeneration = 0;
  let pendingCapturedCase: Promise<void> | undefined;
  let currentTestSignal: AbortSignal | undefined;
  const originalOomScoreAdjustment = process.env.HAPPIER_DAEMON_SPAWNED_CHILD_OOM_SCORE_ADJ;
  const originalSessionWebhookTimeoutMs = process.env.HAPPIER_DAEMON_SESSION_WEBHOOK_TIMEOUT_MS;
  const originalHappyHomeDir = process.env.HAPPIER_HOME_DIR;
  const originalServerUrl = process.env.HAPPIER_SERVER_URL;
  const originalPlatform = process.platform;
  const originalDebug = process.env.DEBUG;

  beforeEach((context) => {
    currentTestSignal = context.signal;
    mocks.spawnHappyCLI.mockReset().mockReturnValue(createFakeChildProcess(4242));
    mocks.writeFile.mockReset().mockResolvedValue(undefined);
    process.env.HAPPIER_DAEMON_SPAWNED_CHILD_OOM_SCORE_ADJ = '321';
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: 'linux',
    });
  });

  afterAll(async () => {
    // The real singleton's shutdown is terminal, not a per-case reset.
    await pluginReloadController.shutdown();
  });

  it.each(['detached', 'cold_host'] as const)('closes the %s launch span on commit refusal', async launchMode => {
    const records = vi.spyOn(logger, 'infoFile');
    try {
      const params = createParams();
      const refusal = { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST, errorMessage: 'commit refused' } as const;
      const sessionHost = launchMode === 'cold_host' ? createDaemonSessionHost(params) : undefined;
      await expect(spawnRegularProcessAndWaitForWebhook({ ...params, sessionHost, revalidateBeforeCommit: async () => refusal }))
        .resolves.toBe(refusal);
      expect(records.mock.calls.filter(([, fields]) => (fields as { phase?: string })?.phase === 'runner_process_start'))
        .toEqual([[expect.any(String), expect.objectContaining({ status: 'refused', launchMode, trackingKey: expect.stringMatching(/^session-/) })]]);
    } finally {
      records.mockRestore();
    }
  });

  it('closes the launch span when launch preparation throws', async () => {
    const records = vi.spyOn(logger, 'infoFile');
    try {
      const error = new Error('marker read failed');
      await expect(spawnRegularProcessAndWaitForWebhook({ ...createParams(), revalidateBeforeCommit: async () => { throw error; } }))
        .rejects.toBe(error);
      expect(records.mock.calls.filter(([, fields]) => (fields as { phase?: string })?.phase === 'runner_process_start'))
        .toEqual([[expect.any(String), expect.objectContaining({ status: 'failed', launchMode: 'detached' })]]);
    } finally {
      records.mockRestore();
    }
  });

  it('returns a typed resource failure when the OS cannot assign a runner pid', async () => {
    const records = vi.spyOn(logger, 'infoFile');
    onTestFinished(() => records.mockRestore());
    const child = createFakeChildProcess(0);
    Object.defineProperty(child, 'pid', { value: undefined });
    mocks.spawnHappyCLI.mockReturnValue(child);
    const params = createParams();
    params.cleanupSpawnResources.mockRejectedValueOnce(new Error('cleanup failed'));
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await vi.waitFor(() => expect(child.listenerCount('error')).toBeGreaterThan(0));
    child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE', syscall: 'spawn' }));
    await expect(pending).resolves.toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_NO_PID,
      errorDetail: { kind: 'spawn_failure', reason: 'too_many_open_files', errno: 'EMFILE' },
      errorMessage: expect.stringContaining("can't open more files") });
    expect(records.mock.calls.filter(([, fields]) => (fields as { phase?: string })?.phase === 'runner_process_start'))
      .toEqual([[expect.any(String), expect.objectContaining({ status: 'failed', launchMode: 'detached' })]]);
    expect(params.cleanupSpawnResources).toHaveBeenCalled();
    expect(params.spawnLifecycleCallbacks.cleanupPendingSessionAttach).toHaveBeenCalled();
  });

  it('retains the original no-PID errno and final cwd through the terminal Action result', async () => {
    const child = createFakeChildProcess(0);
    Object.defineProperty(child, 'pid', { value: undefined });
    mocks.spawnHappyCLI.mockReturnValue(child);
    const params = { ...createParams(), directory: '/var/lib/happier/members/private-home' };
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await vi.waitFor(() => expect(child.listenerCount('error')).toBeGreaterThan(0));
    child.emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES', errno: -13, syscall: 'spawn' }));
    const failure = await pending;
    expect(failure).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_NO_PID,
      errorDetail: { kind: 'spawn_failure', errno: 'EACCES', nativeErrno: -13, cwd: params.directory } });
    if (failure.type !== 'error') throw new Error('Expected native refusal');
    const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(failure));
    expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
    }))).toMatchObject({ type: 'error', launchError: { code: SPAWN_SESSION_ERROR_CODES.SPAWN_NO_PID,
      spawnFailure: { reason: 'other', errno: 'EACCES', nativeErrno: -13, cwd: params.directory } } });
  });

  it.each([false, true])('preserves the native refusal at the strict Action sink (cleanup failure: %s)', async cleanupFails => {
    mocks.spawnHappyCLI.mockImplementationOnce(() => {
      throw Object.assign(new Error('Native process file limit'), { code: 'EMFILE', syscall: 'spawn' });
    });
    const params = createParams();
    // The launch resource's cleanup invokes an external OS/file boundary.
    if (cleanupFails) params.cleanupSpawnResources.mockRejectedValueOnce(new Error('private cleanup failure'));
    const failure = await spawnRegularProcessAndWaitForWebhook(params);
    expect(failure).toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorDetail: { kind: 'spawn_failure', reason: 'too_many_open_files', errno: 'EMFILE' } });
    if (failure.type !== 'error') throw new Error('Native refusal unexpectedly succeeded');
    const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(failure));
    const result = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
    }));
    expect(result).toMatchObject({ type: 'error', launchError: {
      code: 'EMFILE',
      message: expect.stringContaining("can't open more files"),
    } });
    expect(JSON.stringify(result)).not.toContain('private cleanup failure');
    expect(params.spawnLifecycleCallbacks.cleanupPendingSessionAttach).toHaveBeenCalled();
    if (cleanupFails) expect(params.logDebug).toHaveBeenCalledWith(expect.stringContaining('cleanup'), expect.anything());
  });

  it.skipIf(originalPlatform === 'win32').each([
    ['codex', 'acp', 'none', 'herdr'],
    ['codex', 'appServer', 'provider_attach', 'herdr'],
    ['codex', 'appServer', 'provider_attach', 'plain'],
    ['opencode', 'server', 'provider_attach', 'herdr'],
    ['opencode', 'server', 'provider_attach', 'plain'],
    ['claude', 'agentSdk', 'runner', 'plain'],
    ['claude', 'unifiedTerminal', 'managed_terminal', 'zellij'],
  ] as const)('carries captured %s/%s %s placement for %s through the real route without hosting its controller', async (agentId, backendMode, presentationKind, requestedHost) => {
    const signal = currentTestSignal;
    if (!signal) throw new Error('The canonical test context did not provide its cancellation signal');
    let currentPhase = 'entrypoint';
    let childToCancel: ChildProcess | undefined;
    let normalChildToCancel: ChildProcess | undefined;
    let releaseHeldRead: (() => void) | undefined;
    const enterPhase = (phase: string) => {
      signal.throwIfAborted();
      currentPhase = phase;
    };
    const cancelOwnedWork = () => {
      console.error('[captured-route-fixture] Test aborted', { agentId, backendMode, phase: currentPhase });
      releaseHeldRead?.();
      for (const child of [childToCancel, normalChildToCancel]) {
        if (child?.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      }
    };
    signal.addEventListener('abort', cancelOwnedWork, { once: true });
    const work = withTempHappyCliEntrypoint(async (entrypoint) => {
      const envScope = createSpawnHappyCliEnvScope();
      const features = createEnvKeyScope(['HAPPIER_FEATURE_AGENTS_CLAUDE_UNIFIED_TERMINAL__ENABLED', 'HAPPIER_FEATURE_SESSIONS_DIRECT__ENABLED']);
      features.patch({ HAPPIER_FEATURE_AGENTS_CLAUDE_UNIFIED_TERMINAL__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_DIRECT__ENABLED: '1' });
      envScope.patch({ HAPPIER_CLI_SUBPROCESS_RUNTIME: 'node', HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: entrypoint,
        HAPPIER_MANAGED_NODE_BIN: process.execPath, HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0' });
      try {
        await withTempDir('happier-headless-spawn-custody-', async (homeDir) => await withHerdrApi(async api => {
          const previousHomeDir = process.env.HAPPIER_HOME_DIR;
          const previousHerdrBinary = process.env.HERDR_BIN_PATH;
          process.env.HAPPIER_HOME_DIR = homeDir;
          api.setServerVersion('0.9.3');
          process.env.HERDR_BIN_PATH = writeExecutableShimSync({
            dir: homeDir, fileName: 'herdr', contents: `#!${process.execPath}\nconst args=process.argv.slice(2);\nif(args.includes('--version'))console.log('herdr 0.9.3');\nelse console.log(${JSON.stringify(JSON.stringify({ sessions: [{ name: 'fixture', socket_path: api.socketPath, running: true }] }))});\n`,
          });
          reloadConfiguration();
          const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
          mocks.writeFile.mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
            // Keep real fixture persistence; the Linux resource adapter must not write test /proc state.
            if (typeof args[0] === 'string' && args[0].startsWith('/proc/')) return;
            return await fs.writeFile(...args);
          });
          const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(homeDir, 'device-local-key.json') });
          const child = spawn(process.execPath, ['-e', '/* herdr-route-captured-boundary */ setInterval(() => {}, 1000)'], { cwd: homeDir, detached: true, stdio: 'ignore' });
          childToCancel = child;
          await once(child, 'spawn');
          const exited = once(child, 'exit');
          const pid = child.pid!;
          mocks.spawnHappyCLI.mockReturnValueOnce(child);
          const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>();
          const spawnResourceCleanupByKey = new Map();
          const sessionAttachCleanupByKey = new Map();
          const onChildExited = createOnChildExited({
            trackedSessionsByKey, spawnResourceCleanupByKey, sessionAttachCleanupByKey,
            getApiMachineForSessions: () => null,
          });
          const spawnLifecycleCallbacks = createSpawnLifecycleCallbacks({
            connectedServicesBindingsRaw: null, catalogAgentId: null, materializationKey: '',
            hasConnectedServiceAuth: () => false,
            getSpawnResourceCleanupOnExit: () => null, onSpawnResourceCleanupArmed: () => {},
            spawnResourceCleanupByKey,
            getSessionAttachCleanup: () => null, setSessionAttachCleanup: () => {},
            sessionAttachCleanupByKey,
            persistAcceptedSpawnMarker: (trackedSession) => persistAcceptedSpawnMarker({ trackedSession, deviceLocalSecretStorage }),
          });
          const params = {
            ...createParams(), args: [agentId], directory: homeDir, trackedSessionsByKey, onChildExited, spawnLifecycleCallbacks,
            options: { directory: homeDir, runtimeDescriptorV1: { v: 1 as const, agentId, agent: { backendMode } } },
            trackedSpawnOptions: {
              directory: homeDir,
              backendTarget: { kind: 'backend' as const, sourceKind: 'built_in' as const, backendId: agentId },
              terminal: { mode: requestedHost, herdr: { sessionName: 'fixture' } },
            },
          };
          const developmentRoots = createDaemonPluginDevelopmentRootsOwner({ happyHomeDir: homeDir,
            submitObservation: async () => { throw new Error('This fixture does not observe development sources'); } });
          let bootstrap: Awaited<ReturnType<typeof prepareRunnerAgentSessionBootstrapForLease>> = null;
          let relayToClose: Server | undefined;
          const previousServer = process.env.HAPPIER_SERVER_URL;
          try {
            enterPhase('registry admission');
            const generation = ++routeRegistryGeneration;
            const registry = await resolveExecutablePluginRuntimeRegistry({ happyHomeDir: homeDir, generation,
              resolveDevelopmentSourceAuthority: developmentRoots.resolveDevelopmentSourceAuthority });
            const adoption = await pluginReloadController.adoptPreparedRuntimeRegistry({ registry, changedPluginIds: [],
              durableRevision: generation, runningSessionDisposition: 'retainRunningSessions' });
            if (!adoption.ok) throw new Error('Failed to prepare actual daemon runtime');
            enterPhase('selected runtime');
            const surfaces = await resolveBackendExecutionSurfaces(params.trackedSpawnOptions.backendTarget, { runtimeRegistry: registry });
            if (!surfaces.resolveTerminalPresentation) throw new Error('Actual runtime has no placement owner');
            const selection = {
              cwd: homeDir, requestedHost, runtimeDescriptorV1: params.options.runtimeDescriptorV1,
              launchEnvironment: { values: {}, unset: [] },
            };
            const selected = await resolveDaemonSessionTerminalPresentation(surfaces, selection);
            expect(selected.kind).toBe(presentationKind);
            if (!selected.runtimeDescriptorV1) throw new Error('The actual placement owner did not capture its selected runtime');
            expect(selected.runtimeDescriptorV1).toMatchObject(params.options.runtimeDescriptorV1);
            const recoveryPresentation = await resolveDaemonSessionTerminalPresentation(surfaces, {
              ...selection, runtimeDescriptorV1: selected.runtimeDescriptorV1,
            }, 'session-1');
            expect(recoveryPresentation).toEqual(presentationKind === 'provider_attach'
              ? { ...selected, startingMode: 'remote' }
              : selected);
            if (presentationKind === 'provider_attach') {
              expect(selected.startingMode).toBe(requestedHost === 'plain' ? 'remote' : 'terminal');
            }
            const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
            try {
              bootstrap = await prepareRunnerAgentSessionBootstrapForLease({
                target: params.trackedSpawnOptions.backendTarget, lease,
                launch: { runtimeDescriptorV1: selected.runtimeDescriptorV1 },
              });
            } finally { await lease.release(); }
            if (!bootstrap) throw new Error('The actual admitted Agent did not issue its runner bootstrap');
            enterPhase('controller route');
            const terminalRequest = resolveTerminalRequestFromSpawnOptions({ happyHomeDir: homeDir, terminal: params.trackedSpawnOptions.terminal });
            if (terminalRequest.requested === 'herdr') {
              const client = createHerdrClient({ binary: process.env.HERDR_BIN_PATH!, sessionName: terminalRequest.herdr.sessionName,
                processEnv: params.processEnv, actionTimeoutMs: HERDR_ACTION_TIMEOUT_MS, startupTimeoutMs: HERDR_STARTUP_TIMEOUT_MS });
              terminalRequest.herdr.socketPath = await client.ensureServer();
              expect(terminalRequest.herdr.socketPath).toBe(api.socketPath);
            }
            const pending = routeSpawnModeAndWaitForWebhook({ ...params,
              runnerAgentSessionBootstrapAuthorization: bootstrap.authorization,
              extraEnvForChildWithMessage: bootstrap.childEnv,
              terminalPresentation: selected,
              terminalRequest,
              effectiveBackendTargetV2: params.trackedSpawnOptions.backendTarget,
              happyHomeDir: homeDir, onUntrackedHostedChild: () => {},
            });
            await vi.waitFor(() => expect(params.spawnAwaiterByKey.has(sessionKeyForPid(params, pid))).toBe(true)).catch(async () => {
              const result = await pending;
              expect(api.requests.filter(request => request.method === 'layout.apply')).toEqual([]);
              expect(result).toEqual({ type: 'success', sessionId: 'session-1' });
            });
            const tracked = trackedForPid(trackedSessionsByKey, pid)!;
            // Network webhook boundary: the pre-session PID placeholder is sufficient for this spawn-custody assertion.
            params.spawnAwaiterByKey.get(sessionKeyForPid(params, pid))?.({ ...tracked });
            await pending;
            enterPhase('bootstrap metadata');
            expect(api.requests.filter(request => request.method === 'layout.apply')).toEqual([]);
            // The native-client placement must cross the actual CLI ingress,
            // not just remain in the daemon's selection result.
            const launchArgs: unknown = mocks.spawnHappyCLI.mock.calls.at(-1)?.[0];
            expect(mocks.spawnHappyCLI.mock.calls.at(-1)?.[1]).toMatchObject({ stdio: ['ignore', 'pipe', 'pipe'] });
            if (!Array.isArray(launchArgs) || !launchArgs.every((arg): arg is string => typeof arg === 'string')) {
              throw new Error('The actual controller launch did not reach the OS boundary');
            }
            const terminal = parseAndStripTerminalRuntimeFlags([...launchArgs].slice(1));
            const parsed = partitionProviderSessionArgs({ args: terminal.argv, providerSubcommand: agentId });
            const expectedStartingMode = requestedHost === 'plain' || presentationKind === 'none' ? 'remote' : 'terminal';
            expect(parsed.startingMode).toBe(expectedStartingMode);
            const providerOptions = await resolveProviderSessionRuntimePreferences(agentId, buildAgentCliSessionCommandBuildInput({
              settings: {}, processEnv: {}, startedBy: 'daemon', isExplicitCliSubcommand: true, parsed,
            }));
            const binding = buildPluginSessionBindingInput({
              credentials: { token: 'fixture-token', encryption: null }, directory: homeDir,
              startingMode: parsed.startingMode, ...providerOptions,
              startedBy: parsed.startedBy, terminalRuntime: terminal.terminal,
            });
            expect(binding.runtimePreferences.startingMode).toBe(expectedStartingMode === 'terminal' && agentId === 'codex' ? 'local' : expectedStartingMode);
            if (requestedHost !== 'plain' && (presentationKind === 'provider_attach' || presentationKind === 'managed_terminal')) {
              expect(binding.runtimePreferences.terminal).toMatchObject({ mode: 'plain', requested: requestedHost });
              if (requestedHost === 'herdr') expect(binding.runtimePreferences.terminal).toMatchObject({ herdrSessionName: 'fixture', herdrSocketPath: api.socketPath });
            }
            const source = await createRunnerAgentSessionRuntimeBootstrap({
              happyHomeDir: homeDir, publicReleaseRing: configuration.publicReleaseRing,
              authorityFilePath: bootstrap.authorization.authorityFilePath,
              bootstrapFilePath: bootstrap.authorization.bootstrapFilePath,
            });
            if (!source) throw new Error('The actual runner could not consume its admitted bootstrap');
            const hostOptions = buildPluginHostSessionRuntimeOptions({ ...binding, bootstrap: {
              ...binding.bootstrap, runtimeDescriptorV1: source.startupRuntimeDescriptorV1,
            } });
            const captured = createSessionMetadata({
              flavor: agentId, machineId: 'route-machine', directory: homeDir,
              runtimeDescriptorV1: hostOptions.runtimeDescriptorV1,
              launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
            });
            expect(captured.metadata.runtimeDescriptorV1).toEqual(selected.runtimeDescriptorV1);
            const marker = (await listSessionMarkers()).find((candidate) => candidate.pid === pid);
            expect(tracked.spawnOptions?.terminal?.mode).toBe(presentationKind === 'none' ? 'plain' : requestedHost);
            expect(marker?.respawn?.terminal?.mode).toBe(presentationKind === 'none' ? 'plain' : requestedHost);
            expect(tracked.hostedTerminal).toBeUndefined();
            expect(tracked.tmuxSessionId).toBeUndefined();
            if (presentationKind === 'provider_attach' || backendMode === 'agentSdk') {
              // The socket is the external presenter boundary. The registered
              // runtime, exact descriptor, runner-presence and disposition owners remain real.
              api.panes.add('managed');
              const attachment = await writeTerminalHostAttachmentInfo({
                happyHomeDir: homeDir, sessionId: 'session-1', handle: {
                  kind: 'herdr', sessionName: 'fixture', socketPath: api.socketPath,
                  paneId: 'managed', terminalId: 'terminal_1',
                  attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
                },
              });
              if (attachment.version !== 2) throw new Error('The actual owned descriptor was not written');
              const candidate = {
                sessionId: 'session-1', trackingKey: tracked.trackingKey, pid, happyHomeDir: homeDir,
                attachmentId: attachment.attachmentId, handle: attachment.handle,
                spawnOptions: { ...tracked.spawnOptions, directory: homeDir, backendTarget: params.trackedSpawnOptions.backendTarget,
                  runtimeDescriptorV1: selected.runtimeDescriptorV1,
                  environmentVariables: selected.environmentOverlay },
              };
              if (presentationKind === 'provider_attach') {
                // Accepted webhook data is a network boundary; all runtime
                // selection and the metadata producer above remain canonical.
                const observed: TrackedSession = { ...tracked, happySessionId: 'session-1',
                  spawnOptions: candidate.spawnOptions, happySessionMetadataFromLocalWebhook: captured.metadata };
                trackedSessionsByKey.set(tracked.trackingKey, observed);
                api.panes.delete('managed');
                const rawSession = createSessionRecordFixture({ id: 'session-1', encryptionMode: 'plain',
                  metadataLayoutVersion: 0, metadataVersion: 4,
                  metadata: JSON.stringify({ ...captured.metadata, terminal: { mode: 'herdr',
                    controlServiceabilityV1: { v: 1, attachmentId: attachment.attachmentId, state: 'servable', observedAt: 1 } } }),
                });
                const retirementRequests: unknown[] = [];
                const relay = createServer(async (request, response) => {
                  response.setHeader('Content-Type', 'application/json');
                  if (request.method === 'GET' && request.url === ACCOUNT_SECURITY_PATH_V1) {
                    response.end(JSON.stringify(AccountSecurityGetResponseV1Schema.parse({ v: 1,
                      encryptionMode: 'plain', nativeEmail: null,
                      password: { status: 'not_enrolled', revision: null } })));
                  } else if (request.method === 'GET' && request.url === '/v2/sessions/session-1') {
                    response.end(JSON.stringify({ session: rawSession }));
                  } else if (request.method === 'GET' && request.url === '/v1/account/encryption/currentness') {
                    response.end(JSON.stringify({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
                  } else if (request.method === 'PATCH' && request.url === '/v2/sessions/session-1') {
                    request.setEncoding('utf8');
                    let body = '';
                    for await (const chunk of request) {
                      if (typeof chunk !== 'string') throw new Error('Unexpected HTTP body chunk');
                      body += chunk;
                    }
                    retirementRequests.push(JSON.parse(body));
                    response.end(JSON.stringify({ success: true, metadataLayoutVersion: 1,
                      sharedMetadata: { version: 5 }, agentState: { version: 0 } }));
                  } else { response.statusCode = 404; response.end('{}'); }
                });
                relayToClose = relay;
                await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
                {
                const address = relay.address();
                if (!address || typeof address === 'string') throw new Error('The owned relay did not bind a TCP endpoint');
                process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${address.port}`;
                reloadConfiguration();
                const lock = await acquireDaemonLock();
                if (!lock) throw new Error('The owned heartbeat fixture did not acquire its daemon lock');
                let interval: NodeJS.Timeout | undefined;
                const terminalMembershipLifetime = new AbortController();
                const originalSetInterval = global.setInterval;
                let tick: () => Promise<void> = async () => { throw new Error('The heartbeat clock was not scheduled'); };
                const clock = vi.spyOn(global, 'setInterval').mockImplementation((handler, delay, ...args) => {
                  tick = async () => { await handler(...args); };
                  return originalSetInterval(() => {}, delay);
                });
                try {
                  const hostAdapter = createHerdrTerminalHostAdapter({ binary: process.env.HERDR_BIN_PATH!,
                    sessionName: 'fixture', socketPath: api.socketPath,
                    actionTimeoutMs: HERDR_ACTION_TIMEOUT_MS, startupTimeoutMs: HERDR_STARTUP_TIMEOUT_MS });
                  const currentCliVersion = resolveComparableCliVersion({ fallbackVersion: '0.3.0', projectRootPath: projectPath() });
                  const readAttachment = observePublishedTerminalHostAttachments({
                    happyHomeDir: homeDir, signal: terminalMembershipLifetime.signal,
                  });
                  const heartbeatParams = {
                    trackedSessionsByKey, spawnResourceCleanupByKey, sessionAttachCleanupByKey,
                    getApiMachineForSessions: () => null, onChildExited,
                    fileState: { pid: process.pid, httpPort: address.port,
                      startedAt: Date.now(), startedWithCliVersion: currentCliVersion,
                      daemonLogPath: join(homeDir, 'heartbeat.log') },
                    currentCliVersion,
                    onTrackedSessionHealthy: (current: TrackedSession) => superviseTrackedOptionalTerminalPresentation({
                      tracked: current, isCurrent: () => trackedSessionsByKey.get(tracked.trackingKey) === current, happyHomeDir: homeDir,
                      readAttachment,
                      loadTerminalHostAdapters: async () => ({ herdr: hostAdapter }),
                      retireExactTerminalControlServiceability: (fact) => retireExactTerminalControlServiceability({
                        credentials: { token: 'fixture-token', encryption: null }, sessionId: fact.sessionId,
                        attachmentId: fact.attachmentInfo.attachmentId, terminalMode: fact.terminalMode }),
                    }),
                  };
                  interval = startDaemonHeartbeatLoop(heartbeatParams);
                  clock.mockRestore();
                  enterPhase('heartbeat retirement');
                  await tick();
                  enterPhase('Stop safety guards');
                  expect(await readTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1' })).toBeNull();
                  const retirement = SessionMetadataTuplePatchV1Schema.parse(retirementRequests.at(-1));
                  if (retirement.mode !== 'owner_migration' || retirement.target.ownerMetadata.t !== 'plain') throw new Error('The real plain owner did not publish retirement');
                  expect(retirement.target.ownerMetadata.v).toMatchObject({ runtime: { terminal: { controlServiceabilityV1: {
                    attachmentId: attachment.attachmentId, retired: true, state: 'unknown', reason: 'attachment_retired' } } } });
                  expect(child.exitCode).toBeNull();
                  expect(child.signalCode).toBeNull();
                  expect(process.kill(pid, 0)).toBe(true);
                  expect(trackedSessionsByKey.get(tracked.trackingKey)).toBe(observed);
                  expect((await listSessionMarkers()).some((current) => current.pid === pid)).toBe(true);
                  const markerBeforeStop = (await listSessionMarkers()).find(current => current.pid === pid);
                  expect(observed.processStartTimeMs).toBeTypeOf('number');
                  expect(markerBeforeStop?.processStartTimeMs).toBe(observed.processStartTimeMs);
                  if (typeof observed.processStartTimeMs !== 'number') throw new Error('The accepted marker lacks its real OS generation');
                  const stop = createStopSession({ trackedSessionsByKey,
                    areTrackedRunnersExited: ({ trackedPids }) => waitForTrackedRunnerProcessesExit({
                      runners: trackedPids.map(pid => ({ pid })), timeoutMs: 0, pollIntervalMs: 0 }),
                    waitForTrackedRunnersExit: ({ trackedPids }) => waitForTrackedRunnerProcessesExit({
                      runners: trackedPids.map(pid => ({ pid })), timeoutMs: configuration.daemonSpawnExistingSessionWaitForExitMs,
                      pollIntervalMs: configuration.daemonSpawnExistingSessionWaitForExitPollIntervalMs, onExitObserved: onChildExited }),
                  });
                  trackedSessionsByKey.set(tracked.trackingKey, { ...observed, processStartTimeMs: observed.processStartTimeMs + 1 });
                  expect(await stop('session-1')).toEqual({ status: 'incomplete', reason: requestedHost === 'plain'
                    ? 'runner_signal_incomplete' : 'missing_attachment_identity' });
                  expect(process.kill(pid, 0)).toBe(true);
                  if (requestedHost !== 'plain') {
                    trackedSessionsByKey.set(tracked.trackingKey, { ...observed, startedBy: 'terminal' });
                    expect(await stop('session-1')).toEqual({ status: 'incomplete', reason: 'missing_attachment_identity' });
                    expect(process.kill(pid, 0)).toBe(true);
                  }
                  trackedSessionsByKey.set(tracked.trackingKey, observed);
                  // Hold only the genuine procfs read; a replacement tracked
                  // object cannot inherit the earlier absent-presenter proof.
                  const fsBoundary = await import('node:fs/promises');
                  let readStarted = false;
                  let releaseRead = () => {};
                  const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
                  releaseHeldRead = releaseRead;
                  const readSpy = vi.spyOn(fsBoundary, 'open').mockImplementation(async (...args) => {
                    if (args[0] !== `/proc/${pid}/stat`) return await fs.open(...args);
                    return procfsFileHandle(await fs.readFile(args[0]), async () => {
                      if (readStarted) return;
                      readStarted = true;
                      await readGate;
                    });
                  });
                  const replacedStop = stop('session-1');
                  try {
                    await vi.waitFor(() => expect(readStarted).toBe(true));
                    trackedSessionsByKey.set(tracked.trackingKey, { ...observed });
                    releaseRead();
                    expect(await replacedStop).toEqual({ status: 'incomplete', reason: requestedHost === 'plain'
                      ? 'runner_signal_incomplete' : 'missing_attachment_identity' });
                    expect(process.kill(pid, 0)).toBe(true);
                  } finally {
                    releaseRead();
                    try { await replacedStop; }
                    finally {
                      readSpy.mockRestore();
                      releaseHeldRead = undefined;
                      trackedSessionsByKey.set(tracked.trackingKey, observed);
                    }
                  }
                  enterPhase('positive Stop');
                  expect(await stop('session-1')).toEqual({ status: 'stopped' });
                  await exited;
                  expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
                } finally {
                  terminalMembershipLifetime.abort();
                  if (interval) clearInterval(interval);
                  clock.mockRestore();
                  await releaseDaemonLock(lock);
                }
                }
                enterPhase('orphan presenter recovery');
                api.panes.add('managed');
                await writeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1', handle: attachment.handle });
              }
              const supervision = await superviseDisconnectedTerminalHostCandidate({
                candidate, terminalHostAdapters: { herdr: createHerdrTerminalHostAdapter({
                  binary: process.env.HERDR_BIN_PATH!, sessionName: 'fixture', socketPath: api.socketPath,
                  actionTimeoutMs: HERDR_ACTION_TIMEOUT_MS, startupTimeoutMs: HERDR_STARTUP_TIMEOUT_MS,
                }) },
                probeSessionServiceability: (sessionId) => probeSessionRunnerServiceability({
                  sessionId, trackedSessions: [],
                  probeCapability: async () => { throw new Error('An absent runner cannot serve its control endpoint'); },
                }),
              });
              if (presentationKind === 'provider_attach') {
                expect(resolveDisconnectedTerminalHostResumeGate(supervision)).toEqual({ action: 'resume' });
                expect(api.panes.has('managed')).toBe(false);
                expect(await readTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1' })).toBeNull();
              } else {
                expect(supervision).toEqual({ state: 'recoverable_unservable', reason: 'runner_absent' });
                expect(resolveDisconnectedTerminalHostResumeGate(supervision)).toEqual({ action: 'fence', reason: 'runner_absent' });
                expect(api.panes.has('managed')).toBe(true);
                const retainedAttachment = await readTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1' });
                if (retainedAttachment?.version !== 2) throw new Error('The owned host descriptor was not retained');
                expect(retainedAttachment.attachmentId).toBe(attachment.attachmentId);
                // This separate custody observation models the SDK runner's
                // actual owned host, not its earlier plain placement request.
                const hostedTerminal = buildTerminalMetadataFromHostHandle(attachment.handle);
                if (hostedTerminal.mode !== 'herdr' || !hostedTerminal.herdr?.sessionName) {
                  throw new Error('The owned Herdr descriptor did not project its host metadata');
                }
                const observed: TrackedSession = { ...tracked, happySessionId: 'session-1',
                  spawnOptions: { ...candidate.spawnOptions, terminal: {
                    mode: 'herdr', herdr: { sessionName: hostedTerminal.herdr.sessionName },
                  } },
                  happySessionMetadataFromLocalWebhook: { ...captured.metadata, terminal: hostedTerminal },
                };
                trackedSessionsByKey.set(tracked.trackingKey, observed);
                await removeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1',
                  expectedAttachmentId: attachment.attachmentId });
                expect(await createStopSession({ trackedSessionsByKey })('session-1')).toEqual({ status: 'incomplete', reason: 'missing_attachment_identity' });
                expect(child.exitCode).toBeNull();
                expect(child.signalCode).toBeNull();
              }
              if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
              await exited;
              enterPhase('final-exit custody');
              const finalExitTracked: TrackedSession = { ...tracked, happySessionId: 'session-1',
                spawnOptions: candidate.spawnOptions, happySessionMetadataFromLocalWebhook: captured.metadata,
                publishedTerminalControlServiceabilityAttachmentId: attachment.attachmentId };
              if (presentationKind === 'provider_attach') {
                const replacement = await writeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1',
                  handle: { ...attachment.handle, attachmentId: createTerminalAttachmentId() } });
                const exitCandidate = await resolveTrackedSessionTerminalHostExitCandidate({ tracked: finalExitTracked,
                  pid, happyHomeDir: homeDir, attachmentInfo: replacement });
                expect(exitCandidate?.attachmentId).toBe(replacement.attachmentId);
                await removeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1',
                  expectedAttachmentId: replacement.attachmentId });
                await expect(Promise.resolve().then(() => resolveTrackedSessionTerminalHostExitCandidate({
                  tracked: finalExitTracked, pid, happyHomeDir: homeDir, attachmentInfo: null,
                }))).resolves.toBeNull();
                enterPhase('marker custody neighbors');
                const owned = await writeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1',
                  handle: { ...attachment.handle, attachmentId: createTerminalAttachmentId() } });
                expect(await shouldRetainTrackedTerminalHostExitMarker({ tracked: finalExitTracked, happyHomeDir: homeDir })).toBe(true);
                expect(await shouldRetainTrackedTerminalHostExitMarker({
                  tracked: { ...finalExitTracked, publishedTerminalControlServiceabilityAttachmentLifecycle: 'borrowed' },
                  happyHomeDir: homeDir,
                })).toBe(true);
                await removeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1',
                  expectedAttachmentId: owned.attachmentId });
                const hostPath = join(homeDir, 'terminal', 'sessions', 'session-1.host.json');
                await fs.writeFile(hostPath, JSON.stringify({ version: 1, sessionId: 'session-1',
                  handle: attachment.handle, updatedAt: 1 }), 'utf8');
                expect(await readTerminalHostAttachmentState({ happyHomeDir: homeDir, sessionId: 'session-1' }))
                  .toMatchObject({ status: 'present', info: { version: 1 } });
                expect(await shouldRetainTrackedTerminalHostExitMarker({ tracked: finalExitTracked, happyHomeDir: homeDir })).toBe(true);
                await fs.unlink(hostPath);
                const borrowed = await writeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1',
                  handle: attachment.handle, lifecycle: 'borrowed' });
                expect(await shouldRetainTrackedTerminalHostExitMarker({ tracked: finalExitTracked, happyHomeDir: homeDir })).toBe(false);
                await removeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1',
                  expectedAttachmentId: borrowed.attachmentId });
                await fs.writeFile(hostPath, '{', 'utf8');
                expect(await readTerminalHostAttachmentState({ happyHomeDir: homeDir, sessionId: 'session-1' }))
                  .toEqual({ status: 'unreadable', reason: 'invalid' });
                expect(await shouldRetainTrackedTerminalHostExitMarker({ tracked: finalExitTracked, happyHomeDir: homeDir })).toBe(true);
                await fs.unlink(hostPath);
                expect(await shouldRetainTrackedTerminalHostExitMarker({ tracked: finalExitTracked, happyHomeDir: homeDir })).toBe(false);
                // A separate accepted process is required: the preceding Stop
                // already retired the first process's marker. Its genuine zero
                // exit must clear history-only optional presentation custody.
                enterPhase('normal-exit Machine transport');
                const normalChild = spawn(process.execPath, ['-e',
                  'setInterval(() => {}, 1000); process.on("SIGTERM", () => process.exit(0)); process.send({ready:true});'],
                { cwd: homeDir, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
                normalChildToCancel = normalChild;
                const normalExit = once(normalChild, 'exit');
                let machine: ApiMachineClient | undefined;
                try {
                  await once(normalChild, 'message', { signal });
                  enterPhase('normal-exit Machine transport');
                  const normalPid = normalChild.pid;
                  if (!normalPid) throw new Error('The owned normal-exit child did not spawn');
                  const normalTracked: TrackedSession = {
                    trackingKey: legacyPidSessionTrackingKey(normalPid), pid: normalPid, startedBy: 'daemon', childProcess: normalChild,
                    happySessionId: 'session-1', spawnOptions: candidate.spawnOptions,
                    happySessionMetadataFromLocalWebhook: captured.metadata,
                    publishedTerminalControlServiceabilityAttachmentId: attachment.attachmentId,
                    publishedTerminalControlServiceabilityAttachmentLifecycle: 'owned',
                  };
                  trackedSessionsByKey.set(normalTracked.trackingKey, normalTracked);
                  await persistAcceptedSpawnMarker({ trackedSession: normalTracked, deviceLocalSecretStorage });
                  expect((await listSessionMarkers()).some(marker => marker.pid === normalPid)).toBe(true);
                  const machineSocket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event) => {
                    if (event === MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1) {
                      return MachineUpdateOperationProtocolCapabilitiesResponseV1Schema.parse({ v: 1, result: 'success', revision: 1 });
                    }
                    if (event === MACHINE_SESSION_TERMINAL_CAPTURE_EVENT_V1) {
                      return { v: 1, status: 'already_inactive', sessionId: 'session-1' };
                    }
                    throw new Error(`Unexpected Machine socket request: ${event}`);
                  } });
                  // The transport supplies terminal finality without emitting
                  // an unrelated Machine registration/connect event.
                  machineSocket.connect.mockImplementation(() => machineSocket);
                  bindApiSessionSocketMock(mocks.io, machineSocket);
                  machine = new ApiMachineClient('fixture-token', { id: 'route-machine', encryptionMode: 'plain',
                    metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
                  machine.connect();
                  await vi.waitFor(() => expect(mocks.io).toHaveBeenCalled());
                  enterPhase('normal-exit durable staging');
                  const normalOnChildExited = createOnChildExited({
                    trackedSessionsByKey, spawnResourceCleanupByKey, sessionAttachCleanupByKey,
                    getApiMachineForSessions: () => machine ?? null,
                    shouldPreserveSessionMarkerOnExit: ({ trackedSession }) => shouldRetainTrackedTerminalHostExitMarker({
                      tracked: trackedSession, happyHomeDir: homeDir,
                    }),
                  });
                  normalChild.kill('SIGTERM');
                  expect(await normalExit).toEqual([0, null]);
                  await normalOnChildExited(normalPid, { reason: 'process-exited', code: 0, signal: null });
                  expect(trackedSessionsByKey.has(normalTracked.trackingKey)).toBe(false);
                  expect((await listSessionMarkers()).some(marker => marker.pid === normalPid)).toBe(false);
                } finally {
                  try { await machine?.shutdown(); }
                  finally {
                    if (normalChild.exitCode === null && normalChild.signalCode === null) normalChild.kill('SIGTERM');
                    await normalExit;
                    normalChildToCancel = undefined;
                  }
                }
              } else {
                await removeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId: 'session-1',
                  expectedAttachmentId: attachment.attachmentId });
                await expect(Promise.resolve().then(() => resolveTrackedSessionTerminalHostExitCandidate({
                  tracked: finalExitTracked, pid, happyHomeDir: homeDir, attachmentInfo: null,
                }))).resolves.toBeNull();
              }
            }
          } finally {
            try {
              await bootstrap?.cleanupBootstrapFile();
              await developmentRoots.stop();
            } finally {
              if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
              await exited;
              await onChildExited(pid, { reason: 'test-cleanup', code: null, signal: 'SIGTERM' });
              childToCancel = undefined;
              if (relayToClose) {
                const relay = relayToClose;
                await new Promise<void>((resolve, reject) => relay.close(error => error ? reject(error) : resolve()));
              }
              if (previousServer === undefined) delete process.env.HAPPIER_SERVER_URL;
              else process.env.HAPPIER_SERVER_URL = previousServer;
              if (previousHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
              else process.env.HAPPIER_HOME_DIR = previousHomeDir;
              if (previousHerdrBinary === undefined) delete process.env.HERDR_BIN_PATH;
              else process.env.HERDR_BIN_PATH = previousHerdrBinary;
              reloadConfiguration();
            }
          }
        }));
      } finally {
        envScope.restore();
        features.restore();
      }
    }).finally(() => signal.removeEventListener('abort', cancelOwnedWork));
    pendingCapturedCase = work;
    await work;
  });

  it('tracks the stable V2 authority path and exact bootstrap identity for a runner bootstrap', async () => {
    const params = createParams();
    const pending = (await import(
      './spawnRegularProcessAndWaitForWebhook'
    )).spawnRegularProcessAndWaitForWebhook({
      ...params,
      runnerAgentSessionBootstrapAuthorization: {
        authorityFilePath: '/private/runner-authority.json',
        bootstrapFilePath: '/private/runner-bootstrap.json',
        descriptor: {
          v: 1,
          pluginId: 'plugin.acme',
          pluginVersion: '1.0.0',
          agentId: 'agent',
          backendId: 'agent',
          occurrenceId: 'occurrence:plugin.acme:1',
          sourceCustody: {
            kind: 'managed',
            immutableGenerationId: 'generation-1',
            installSource: 'npm',
          },
        },
      },
      runnerAgentInvocationContext: Object.freeze({
        cwd: '/tmp/happier-project',
        environment: Object.freeze({}),
        providerBindingActive: true,
      }),
      extraEnvForChildWithMessage: {
        PROVIDER_SECRET: 'must-not-become-daemon-authority',
      },
    });

    await vi.waitFor(() => {
      expect(params.spawnAwaiterByKey.has(sessionKeyForPid(params, 4242))).toBe(true);
    });
    const tracked = trackedForPid(params.trackedSessionsByKey, 4242)!;
    expect(tracked).toMatchObject({
      agentRuntimeDaemonServiceAuthorityFilePath:
        '/private/runner-authority.json',
      runnerAgentBootstrapIdentity: {
        agentId: 'agent',
        backendId: 'agent',
      },
      runnerAgentInvocationContext: {
        cwd: '/tmp/happier-project',
        environment: {},
        providerBindingActive: true,
      },
    });
    expect(JSON.stringify(tracked)).not.toContain(
      'must-not-become-daemon-authority',
    );
    params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4242))?.({
      ...tracked,
      happySessionId: 'session-4242',
    });

    await expect(pending).resolves.toEqual({
      type: 'success',
      sessionId: 'session-4242',
    });
    expect(JSON.stringify(params.logDebug.mock.calls)).not.toContain('session-4242');
  });

  it('does not create a child when takeover cancellation arrives during awaited commit revalidation', async () => {
    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const waiter = createPersistedTakeoverAdmissionWaiter();
    const controller = new AbortController();
    const admission = waiter.register({ mode: 'persisted', operationId: 'operation-1', attemptId: 'attempt-1' }, { signal: controller.signal });
    let entered!: () => void;
    let release!: () => void;
    const checking = new Promise<void>((resolve) => { entered = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    const revalidateBeforeCommit = withTakeoverAdmissionCommitRevalidation(admission, async () => {
      entered();
      await held;
      return null;
    });
    const pending = spawnRegularProcessAndWaitForWebhook({
      ...createParams(),
      takeoverAdmission: admission,
      revalidateBeforeCommit,
    });
    await checking;
    controller.abort();
    release();
    await expect(pending).resolves.toMatchObject({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED });
    expect(mocks.spawnHappyCLI).not.toHaveBeenCalled();
    expect(admission.readOutcome()?.status).toBe('failed');
  });

  it('runs the final provider authorization guard immediately before regular child creation', async () => {
    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const refusal = {
      type: 'error' as const,
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorMessage: 'provider_authorization_changed',
    };
    const revalidateBeforeCommit = vi.fn(async () => refusal);

    await expect(spawnRegularProcessAndWaitForWebhook({
      ...createParams(),
      revalidateBeforeCommit,
    })).resolves.toEqual(refusal);

    expect(revalidateBeforeCommit).toHaveBeenCalledTimes(1);
    expect(mocks.spawnHappyCLI).not.toHaveBeenCalled();
  });

  it('matches an early canonical webhook while accepted-marker persistence is blocked and completes once after acceptance', async () => {
    const child = createFakeChildProcess(4243);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    let releaseMarker!: () => void;
    const markerPersisted = new Promise<void>((resolve) => {
      releaseMarker = resolve;
    });
    const params = createParams();
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(async () => {
      await markerPersisted;
    });
    const onTrackedSessionReported = vi.fn();
    const onTrackedSessionReady = vi.fn(async () => {
      expect(params.spawnLifecycleCallbacks.registerConnectedServiceSpawnTarget).toHaveBeenCalledWith(4243);
    });
    const writeSessionMarkerFn = vi.fn(async () => {});

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const { createOnHappySessionWebhook } = await import('../sessions/onHappySessionWebhook');
    const onWebhook = createOnHappySessionWebhook({
      trackedSessionsByKey: params.trackedSessionsByKey,
      spawnAwaiterByKey: params.spawnAwaiterByKey,
      findHappyProcessByPidFn: async () => null,
      writeSessionMarkerFn,
      readCredentialsFn: async () => null,
      onTrackedSessionReady,
      onTrackedSessionReported,
    });
    const pending = spawnRegularProcessAndWaitForWebhook(params);

    await vi.waitFor(() => expect(params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker).toHaveBeenCalledTimes(1));
    expect(trackedForPid(params.trackedSessionsByKey, 4243)).toEqual(expect.objectContaining({
      trackingKey: expect.stringMatching(/^session-/), pid: 4243,
      startedBy: 'daemon',
    }));
    expect(params.spawnAwaiterByKey.has(sessionKeyForPid(params, 4243))).toBe(true);

    const webhookReadiness = onWebhook('session-4243', {
      hostPid: 4243,
      path: '/tmp/happier-project',
      startedBy: 'daemon',
    } as Metadata);
    expect(trackedForPid(params.trackedSessionsByKey, 4243)).toEqual(expect.objectContaining({
      happySessionId: 'session-4243',
    }));
    expect(onTrackedSessionReady).not.toHaveBeenCalled();
    expect(onTrackedSessionReported).not.toHaveBeenCalled();
    expect(writeSessionMarkerFn).not.toHaveBeenCalled();

    releaseMarker();
    await expect(pending).resolves.toEqual({ type: 'success', sessionId: 'session-4243' });
    await expect(webhookReadiness).resolves.toBeUndefined();
    expect(onTrackedSessionReady).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(onTrackedSessionReported).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(writeSessionMarkerFn).toHaveBeenCalledTimes(1));
    expect(params.spawnAwaiterByKey.has(sessionKeyForPid(params, 4243))).toBe(false);
    expect(params.spawnResultResolverByKey.has(sessionKeyForPid(params, 4243))).toBe(false);
    expect(params.spawnWebhookTimeoutByKey.has(sessionKeyForPid(params, 4243))).toBe(false);
  });

  it('keeps one startup owner when canonical activation pauses across wrapper promotion', async () => {
    const wrapperPid = 4244;
    const runnerPid = 4245;
    const child = createFakeChildProcess(wrapperPid);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = createParams();
    let resumeActivation!: () => void;
    const activationPaused = new Promise<void>((resolve) => {
      resumeActivation = resolve;
    });
    const activationStarted = vi.fn();
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker
      .mockImplementationOnce(async (tracked) => {
        tracked.activateConnectedAccountSessionBindingOnCanonicalSession =
          vi.fn(async () => {
            activationStarted();
            await activationPaused;
            return null;
          });
      });
    const promoteSessionMarkerFn = vi.fn(async () => ({
      sourceMarkerOwnership: {
        happySessionId: `PID-${wrapperPid}`,
      },
      targetMarkerOwnership: {
        happySessionId: `PID-${runnerPid}`,
        processCommandHash: 'b'.repeat(64),
        processStartTimeMs: 2_000,
      },
      targetProcessCommand: 'runner command',
    }));
    const { createOnChildExited } =
      await import('../sessions/onChildExited');
    const onChildExited = createOnChildExited({
      trackedSessionsByKey: params.trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      promoteSessionMarkerFn,
      removeSessionMarkerFn: vi.fn(async () => undefined),
    });
    const { createOnHappySessionWebhook } =
      await import('../sessions/onHappySessionWebhook');
    const writeSessionMarkerFn = vi.fn(async () => undefined);
    const onWebhook = createOnHappySessionWebhook({
      trackedSessionsByKey: params.trackedSessionsByKey,
      spawnAwaiterByKey: params.spawnAwaiterByKey,
      getParentPidFn: () => wrapperPid,
      findHappyProcessByPidFn: async () => null,
      readProcessIdentityByPidFn: async () => ({
        pid: runnerPid,
        processStartTimeMs: 2_000,
        command: 'runner command',
      }),
      writeSessionMarkerFn,
      onTrackedSessionReady: vi.fn(async () => undefined),
    });
    const { spawnRegularProcessAndWaitForWebhook } =
      await import('./spawnRegularProcessAndWaitForWebhook');
    const killSpy = vi.spyOn(process, 'kill')
      .mockImplementation(((pid: number, signal?: NodeJS.Signals | number) => {
        if (pid === runnerPid && signal === 0) return true;
        return true;
      }) as typeof process.kill);
    const pending = spawnRegularProcessAndWaitForWebhook({
      ...params,
      onChildExited,
    });
    let originalTrackedSession: TrackedSession | undefined;
    await vi.waitFor(() => {
      originalTrackedSession =
        trackedForPid(params.trackedSessionsByKey, wrapperPid);
      expect(originalTrackedSession).toBeDefined();
    });
    await onWebhook(
      `PID-${runnerPid}`,
      {
        hostPid: runnerPid,
        path: '/tmp/happier-project',
        startedBy: 'daemon',
      } as Metadata,
    );
    const canonicalWebhook = onWebhook(
      'session-promoted',
      {
        hostPid: runnerPid,
        path: '/tmp/happier-project',
        startedBy: 'daemon',
      } as Metadata,
    );
    await vi.waitFor(() => expect(activationStarted).toHaveBeenCalledOnce());

    child.emit('exit', 0, null);
    await vi.waitFor(() => {
      expect(trackedForPid(params.trackedSessionsByKey, runnerPid))
        .toBe(originalTrackedSession);
      expect(promoteSessionMarkerFn).toHaveBeenCalledOnce();
    });
    resumeActivation();

    await expect(canonicalWebhook).resolves.toBeUndefined();
    await expect(pending).resolves.toEqual({
      type: 'success',
      sessionId: 'session-promoted',
    });
    expect(writeSessionMarkerFn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        pid: runnerPid,
        happySessionId: `PID-${runnerPid}`,
      }),
    );
    expect(Boolean(trackedForPid(params.trackedSessionsByKey, wrapperPid))).toBe(false);
    expect(params.spawnAwaiterByKey).toHaveLength(0);
    expect(params.spawnResultResolverByKey).toHaveLength(0);
    expect(params.spawnWebhookTimeoutByKey).toHaveLength(0);
    killSpy.mockRestore();
  });

  it('continues the same startup when the wrapper exits before accepted-marker persistence promotes its live runner', async () => {
    const wrapperPid = 4247;
    const runnerPid = 4248;
    const child = createFakeChildProcess(wrapperPid);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = createParams();
    let releaseMarker!: () => void;
    const markerPersisted = new Promise<void>((resolve) => {
      releaseMarker = resolve;
    });
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker
      .mockImplementationOnce(async (tracked) => {
        await markerPersisted;
      });
    const promoteSessionMarkerFn = vi.fn(async () => ({
      sourceMarkerOwnership: {
        happySessionId: `PID-${wrapperPid}`,
      },
      targetMarkerOwnership: {
        happySessionId: `PID-${runnerPid}`,
        processCommandHash: 'b'.repeat(64),
        processStartTimeMs: 2_000,
      },
      targetProcessCommand: 'runner command',
    }));
    const { createOnChildExited } =
      await import('../sessions/onChildExited');
    const onChildExited = createOnChildExited({
      trackedSessionsByKey: params.trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      promoteSessionMarkerFn,
      removeSessionMarkerFn: vi.fn(async () => undefined),
      processPresenceDependencies: {
        readProcessRunState: async (pid) => pid === runnerPid ? 'servable' : 'dead',
        readProcessIdentityByPid: async (pid) => ({ pid, processStartTimeMs: 2_000, command: 'runner command' }),
      },
    });
    const { createOnHappySessionWebhook } =
      await import('../sessions/onHappySessionWebhook');
    const onWebhook = createOnHappySessionWebhook({
      trackedSessionsByKey: params.trackedSessionsByKey,
      spawnAwaiterByKey: params.spawnAwaiterByKey,
      getParentPidFn: () => wrapperPid,
      findHappyProcessByPidFn: async () => null,
      readProcessIdentityByPidFn: async () => ({
        pid: runnerPid,
        processStartTimeMs: 2_000,
        command: 'runner command',
      }),
      writeSessionMarkerFn: vi.fn(async () => undefined),
    });
    const { spawnRegularProcessAndWaitForWebhook } =
      await import('./spawnRegularProcessAndWaitForWebhook');
    vi.spyOn(process, 'kill')
      .mockImplementation(((candidatePid: number, signal?: NodeJS.Signals | number) => {
        if (candidatePid === runnerPid && signal === 0) return true;
        return true;
      }) as typeof process.kill);

    const pending = spawnRegularProcessAndWaitForWebhook({
      ...params,
      onChildExited,
    });
    await vi.waitFor(() => {
      expect(params.spawnAwaiterByKey.has(sessionKeyForPid(params, wrapperPid))).toBe(true);
    });
    await onWebhook(
      `PID-${runnerPid}`,
      {
        hostPid: runnerPid,
        path: '/tmp/happier-project',
        startedBy: 'daemon',
      } as Metadata,
    );

    child.emit('exit', 0, null);
    releaseMarker();
    await vi.waitFor(() => {
      expect(trackedForPid(params.trackedSessionsByKey, wrapperPid)?.runnerProcessIdentity?.pid).toBe(runnerPid);
    });
    // The existing heartbeat repeats missing-wrapper observations after a held
    // report captures its runner generation; startup keeps the same exit owner.
    await onChildExited(wrapperPid, { reason: 'process-missing', code: null, signal: null });
    await vi.waitFor(() => {
      expect(trackedForPid(params.trackedSessionsByKey, runnerPid))
        .toBeDefined();
    });
    await onWebhook(
      'session-after-early-wrapper-exit',
      {
        hostPid: runnerPid,
        path: '/tmp/happier-project',
        startedBy: 'daemon',
      } as Metadata,
    );

    await expect(pending).resolves.toEqual({
      type: 'success',
      sessionId: 'session-after-early-wrapper-exit',
    });
    expect(Boolean(trackedForPid(params.trackedSessionsByKey, wrapperPid))).toBe(false);
    expect(trackedForPid(params.trackedSessionsByKey, runnerPid))
      .toEqual(expect.objectContaining({
        pid: runnerPid,
        happySessionId: 'session-after-early-wrapper-exit',
      }));
  });

  it('rejects an old webhook success when replacement custody owns the PID before marker acceptance', async () => {
    const child = createFakeChildProcess(4250);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    let releaseMarker!: () => void;
    const markerPersisted = new Promise<void>((resolve) => {
      releaseMarker = resolve;
    });
    const params = createParams();
    const replacementLifecycleCleanup = vi.fn();
    const lifecycleCleanupByPid = new Map<number, () => void>();
    params.onChildExited.mockImplementation(async (pid) => {
      untrackProcess(params, pid);
      params.spawnAwaiterByKey.delete(sessionKeyForPid(params, pid));
      params.spawnResultResolverByKey.delete(sessionKeyForPid(params, pid));
      const cleanup = lifecycleCleanupByPid.get(pid);
      lifecycleCleanupByPid.delete(pid);
      cleanup?.();
    });
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(async () => {
      await markerPersisted;
    });
    const onTrackedSessionReported = vi.fn();
    const writeSessionMarkerFn = vi.fn(async () => {});

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const { createOnHappySessionWebhook } = await import('../sessions/onHappySessionWebhook');
    const onWebhook = createOnHappySessionWebhook({
      trackedSessionsByKey: params.trackedSessionsByKey,
      spawnAwaiterByKey: params.spawnAwaiterByKey,
      findHappyProcessByPidFn: async () => null,
      writeSessionMarkerFn,
      readCredentialsFn: async () => null,
      onTrackedSessionReported,
    });
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await vi.waitFor(() => expect(params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker).toHaveBeenCalledTimes(1));

    const supersededWebhookReadiness = onWebhook('session-old-4250', {
      hostPid: 4250,
      path: '/tmp/happier-project',
      startedBy: 'daemon',
    } as Metadata);
    const supersededWebhookFailure = expect(supersededWebhookReadiness).rejects.toThrow('spawn custody');
    expect(onTrackedSessionReported).not.toHaveBeenCalled();
    expect(writeSessionMarkerFn).not.toHaveBeenCalled();

    const replacementTracked = {
      trackingKey: sessionKeyForPid(params, 4250), pid: 4250,
      startedBy: 'daemon',
      happySessionId: 'PID-4250',
    };
    const replacementAwaiter = vi.fn();
    const replacementResolver = vi.fn();
    const replacementTimeout = setTimeout(() => {}, 60_000);
    params.trackedSessionsByKey.set(sessionKeyForPid(params, 4250), replacementTracked);
    params.spawnAwaiterByKey.set(sessionKeyForPid(params, 4250), replacementAwaiter);
    params.spawnResultResolverByKey.set(sessionKeyForPid(params, 4250), replacementResolver);
    params.spawnWebhookTimeoutByKey.set(sessionKeyForPid(params, 4250), replacementTimeout);
    lifecycleCleanupByPid.set(4250, replacementLifecycleCleanup);

    releaseMarker();
    await expect(pending).resolves.toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
      errorMessage: expect.any(String),
    });
    await Promise.resolve();
    await Promise.resolve();
    await supersededWebhookFailure;

    expect(onTrackedSessionReported).not.toHaveBeenCalled();
    expect(writeSessionMarkerFn).not.toHaveBeenCalled();
    expect(params.spawnLifecycleCallbacks.consumeSessionAttachCleanupForSession).toHaveBeenCalledWith(sessionKeyForPid(params, 4250));
    expect(params.spawnLifecycleCallbacks.registerConnectedServiceSpawnTarget).not.toHaveBeenCalled();
    expect(params.spawnLifecycleCallbacks.registerSpawnResourceCleanupForSession).toHaveBeenCalledWith(sessionKeyForPid(params, 4250));
    expect(params.onChildExited).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
    expect(trackedForPid(params.trackedSessionsByKey, 4250)).toBe(replacementTracked);
    expect(params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4250))).toBe(replacementAwaiter);
    expect(params.spawnResultResolverByKey.get(sessionKeyForPid(params, 4250))).toBe(replacementResolver);
    expect(params.spawnWebhookTimeoutByKey.get(sessionKeyForPid(params, 4250))).toBe(replacementTimeout);
    expect(replacementAwaiter).not.toHaveBeenCalled();
    expect(replacementResolver).not.toHaveBeenCalled();

    child.emit('exit', 1, null);
    await Promise.resolve();
    await Promise.resolve();

    expect(params.onChildExited).not.toHaveBeenCalled();
    expect(trackedForPid(params.trackedSessionsByKey, 4250)).toBe(replacementTracked);
    expect(params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4250))).toBe(replacementAwaiter);
    expect(params.spawnResultResolverByKey.get(sessionKeyForPid(params, 4250))).toBe(replacementResolver);
    expect(params.spawnWebhookTimeoutByKey.get(sessionKeyForPid(params, 4250))).toBe(replacementTimeout);
    expect(lifecycleCleanupByPid.get(4250)).toBe(replacementLifecycleCleanup);
    expect(replacementLifecycleCleanup).not.toHaveBeenCalled();
    clearTimeout(replacementTimeout);
  });

  it.each([false, true])('keeps child-exit observation armed while accepted marker is held (already timed out: %s)', async (timedOut) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    process.env.HAPPIER_DAEMON_SESSION_WEBHOOK_TIMEOUT_MS = '25';
    const child = createFakeChildProcess(4244);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const markerStarted = Promise.withResolvers<void>();
    const heldMarker = Promise.withResolvers<void>();
    let markerPresent = false;
    const params = withCanonicalChildExitOwner(createParams(), async () => {
      markerPresent = false;
    });
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(async () => {
      markerStarted.resolve();
      await heldMarker.promise;
      markerPresent = true;
    });

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const pending = spawnRegularProcessAndWaitForWebhook(params);

    try {
      await markerStarted.promise;
      if (timedOut) {
        await vi.advanceTimersByTimeAsync(25);
        expect(trackedForPid(params.trackedSessionsByKey, 4244)).toMatchObject({
          sessionWebhookTimedOutAtMs: expect.any(Number),
        });
      }
      child.emit('exit', 1, null);
      expect(params.onChildExited).toHaveBeenCalledOnce();
      expect(trackedForPid(params.trackedSessionsByKey, 4244)).toBeDefined();

      heldMarker.resolve();
      const result = await pending;
      expect(trackedForPid(params.trackedSessionsByKey, 4244)).toBeUndefined();
      expect(params.onChildExited).toHaveBeenCalledOnce();
      expect(markerPresent).toBe(false);
      expect(params.onChildExited).toHaveBeenCalledWith(4244, expect.objectContaining({
        reason: 'process-exited-before-webhook',
      }));
      expect(result).toEqual(timedOut ? {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
        errorMessage: 'Session webhook timeout for PID 4244',
      } : {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
        errorMessage: 'Child process exited before session webhook (pid=4244, code=1, signal=null)',
        errorDetail: expect.objectContaining({ kind: 'launch_error', code: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK }),
      });
    } finally {
      heldMarker.resolve();
      vi.useRealTimers();
    }
  });

  it('treats child error as diagnostic until a later exit authoritatively terminates the child', async () => {
    const child = createFakeChildProcess(4245);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    let releaseMarker!: () => void;
    const markerPersisted = new Promise<void>((resolve) => {
      releaseMarker = resolve;
    });
    const flushStreamingSanitizer = vi.fn(() => '');
    const params = {
      ...withCanonicalChildExitOwner(createParams()),
      createStreamingSanitizer: () => {
        const sanitizer = createProviderRedactionLease({ values: [] }).createStreamingSanitizer();
        return { ...sanitizer, flush: () => { flushStreamingSanitizer(); return sanitizer.flush(); } };
      },
    };
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(async () => {
      await markerPersisted;
    });

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const pending = spawnRegularProcessAndWaitForWebhook(params);

    await vi.waitFor(() => expect(params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker).toHaveBeenCalledTimes(1));
    child.emit('error', new Error('spawn failed'));
    expect(params.onChildExited).not.toHaveBeenCalled();
    expect(flushStreamingSanitizer).not.toHaveBeenCalled();
    releaseMarker();

    await vi.waitFor(() => expect(params.spawnAwaiterByKey.has(sessionKeyForPid(params, 4245))).toBe(true));
    expect(params.onChildExited).not.toHaveBeenCalled();
    child.emit('exit', 1, null);

    await expect(pending).resolves.toEqual(expect.objectContaining({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
      errorMessage: expect.stringContaining('Child process exited before session webhook'),
    }));
    expect(params.onChildExited).toHaveBeenCalledTimes(1);
    expect(params.onChildExited).toHaveBeenCalledWith(4245, expect.objectContaining({
      reason: 'process-exited-before-webhook',
    }));
    expect(flushStreamingSanitizer).toHaveBeenCalledTimes(2);
  });

  it('cleans only the exact provisional webhook custody when marker publication fails after an early canonical webhook', async () => {
    const child = createFakeChildProcess(4246);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = createParams();
    params.onChildExited.mockImplementationOnce(async (pid) => {
      untrackProcess(params, pid);
    });
    let rejectMarker!: (error: Error) => void;
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(
      async () => await new Promise<void>((_resolve, reject) => {
        rejectMarker = reject;
      }),
    );
    const onTrackedSessionReported = vi.fn();
    const writeSessionMarkerFn = vi.fn(async () => {});

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const { createOnHappySessionWebhook } = await import('../sessions/onHappySessionWebhook');
    const onWebhook = createOnHappySessionWebhook({
      trackedSessionsByKey: params.trackedSessionsByKey,
      spawnAwaiterByKey: params.spawnAwaiterByKey,
      findHappyProcessByPidFn: async () => null,
      writeSessionMarkerFn,
      readCredentialsFn: async () => null,
      onTrackedSessionReported,
    });
    const pending = spawnRegularProcessAndWaitForWebhook({
      ...params,
    });

    await vi.waitFor(() => expect(params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker).toHaveBeenCalledTimes(1));
    const failedMarkerWebhookReadiness = onWebhook('session-4246', {
      hostPid: 4246,
      path: '/tmp/happier-project',
      startedBy: 'daemon',
    } as Metadata);
    const failedMarkerWebhookFailure = expect(failedMarkerWebhookReadiness).rejects.toThrow('spawn custody');
    expect(trackedForPid(params.trackedSessionsByKey, 4246)).toEqual(expect.objectContaining({
      happySessionId: 'session-4246',
    }));
    expect(params.onChildExited).not.toHaveBeenCalled();
    expect(onTrackedSessionReported).not.toHaveBeenCalled();
    expect(writeSessionMarkerFn).not.toHaveBeenCalled();
    rejectMarker(new Error('marker write rejected'));

    await expect(pending).rejects.toThrow('marker write rejected');
    await failedMarkerWebhookFailure;
    expect(child.kill).not.toHaveBeenCalled();
    expect(params.cleanupSpawnResources).toHaveBeenCalledOnce();
    expect(params.spawnLifecycleCallbacks.cleanupPendingSessionAttach).not.toHaveBeenCalled();
    expect(Boolean(trackedForPid(params.trackedSessionsByKey, 4246))).toBe(false);
    expect(params.spawnAwaiterByKey.has(sessionKeyForPid(params, 4246))).toBe(false);
    expect(params.spawnResultResolverByKey.has(sessionKeyForPid(params, 4246))).toBe(false);
    expect(params.spawnWebhookTimeoutByKey.has(sessionKeyForPid(params, 4246))).toBe(false);
    expect(params.onChildExited).toHaveBeenCalledOnce();
    expect(onTrackedSessionReported).not.toHaveBeenCalled();
    expect(writeSessionMarkerFn).not.toHaveBeenCalled();

    await expect(onWebhook('session-4246', {
      hostPid: 4246,
      path: '/tmp/happier-project',
      startedBy: 'daemon',
    } as Metadata)).resolves.toBeUndefined();
    expect(Boolean(trackedForPid(params.trackedSessionsByKey, 4246))).toBe(false);
    child.emit('exit', null, 'SIGTERM');
    await Promise.resolve();
    expect(params.onChildExited).toHaveBeenCalledOnce();
    expect(Boolean(trackedForPid(params.trackedSessionsByKey, 4246))).toBe(false);
  });

  it('cancels its superseded webhook timeout when marker rejection preserves replacement custody', async () => {
    vi.useFakeTimers();
    process.env.HAPPIER_DAEMON_SESSION_WEBHOOK_TIMEOUT_MS = '25';
    const child = createFakeChildProcess(4247);
    const replacementChild = createFakeChildProcess(4247);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = createParams();
    let rejectMarker!: (error: Error) => void;
    let announceMarker!: () => void;
    const markerStarted = new Promise<void>((resolve) => { announceMarker = resolve; });
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(
      async () => await new Promise<void>((_resolve, reject) => {
        rejectMarker = reject;
        announceMarker();
      }),
    );

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await markerStarted;
    expect(params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker).toHaveBeenCalledTimes(1);
    expect(params.spawnWebhookTimeoutByKey.has(sessionKeyForPid(params, 4247))).toBe(true);

    const replacementTracked = {
      trackingKey: sessionKeyForPid(params, 4247), pid: 4247,
      startedBy: 'daemon',
      happySessionId: 'PID-4247',
      childProcess: replacementChild,
    };
    const replacementAwaiter = vi.fn();
    const replacementResolver = vi.fn();
    const replacementTimeoutCallback = vi.fn();
    const replacementTimeout = setTimeout(replacementTimeoutCallback, 1_000);
    params.trackedSessionsByKey.set(sessionKeyForPid(params, 4247), replacementTracked);
    params.spawnAwaiterByKey.set(sessionKeyForPid(params, 4247), replacementAwaiter);
    params.spawnResultResolverByKey.set(sessionKeyForPid(params, 4247), replacementResolver);
    params.spawnWebhookTimeoutByKey.set(sessionKeyForPid(params, 4247), replacementTimeout);

    await vi.advanceTimersByTimeAsync(50);

    expect(trackedForPid(params.trackedSessionsByKey, 4247)).toBe(replacementTracked);
    expect(params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4247))).toBe(replacementAwaiter);
    expect(params.spawnResultResolverByKey.get(sessionKeyForPid(params, 4247))).toBe(replacementResolver);
    expect(params.spawnWebhookTimeoutByKey.get(sessionKeyForPid(params, 4247))).toBe(replacementTimeout);
    expect(replacementTracked).not.toHaveProperty('sessionWebhookTimedOutAtMs');
    expect(replacementAwaiter).not.toHaveBeenCalled();
    expect(replacementResolver).not.toHaveBeenCalled();
    expect(replacementTimeoutCallback).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
    expect(replacementChild.kill).not.toHaveBeenCalled();
    expect(params.cleanupSpawnResources).not.toHaveBeenCalled();
    expect(params.spawnLifecycleCallbacks.cleanupPendingSessionAttach).not.toHaveBeenCalled();

    rejectMarker(new Error('marker write rejected after replacement'));
    await expect(pending).rejects.toThrow('marker write rejected after replacement');
    expect(child.kill).not.toHaveBeenCalled();
    expect(trackedForPid(params.trackedSessionsByKey, 4247)).toBe(replacementTracked);
    expect(params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4247))).toBe(replacementAwaiter);
    expect(params.spawnResultResolverByKey.get(sessionKeyForPid(params, 4247))).toBe(replacementResolver);
    expect(params.spawnWebhookTimeoutByKey.get(sessionKeyForPid(params, 4247))).toBe(replacementTimeout);
    expect(replacementTracked).not.toHaveProperty('sessionWebhookTimedOutAtMs');
    expect(replacementAwaiter).not.toHaveBeenCalled();
    expect(replacementResolver).not.toHaveBeenCalled();
    expect(replacementTimeoutCallback).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
    expect(replacementChild.kill).not.toHaveBeenCalled();
    clearTimeout(replacementTimeout);
  });

  it('keeps the owned webhook timeout when a successful late marker finds replacement custody', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    process.env.HAPPIER_DAEMON_SESSION_WEBHOOK_TIMEOUT_MS = '25';
    const child = createFakeChildProcess(4247);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = createParams();
    const markerStarted = Promise.withResolvers<void>();
    const heldMarker = Promise.withResolvers<void>();
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(async () => {
      markerStarted.resolve();
      await heldMarker.promise;
    });
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    try {
      await markerStarted.promise;
      await vi.advanceTimersByTimeAsync(25);
      const trackingKey = sessionKeyForPid(params, 4247);
      expect(params.trackedSessionsByKey.get(trackingKey)).toMatchObject({
        sessionWebhookTimedOutAtMs: expect.any(Number),
      });
      const replacement: TrackedSession = { trackingKey, pid: 4247, startedBy: 'daemon', happySessionId: 'replacement' };
      params.trackedSessionsByKey.set(trackingKey, replacement);
      heldMarker.resolve();

      const result = await pending;
      expect(params.trackedSessionsByKey.get(trackingKey)).toBe(replacement);
      expect(params.onChildExited).not.toHaveBeenCalled();
      expect(child.kill).not.toHaveBeenCalled();
      expect(result).toEqual({
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
        errorMessage: 'Session webhook timeout for PID 4247',
      });
    } finally {
      heldMarker.resolve();
      vi.useRealTimers();
    }
  });

  it('settles an exiting old child after marker acceptance without delegating replacement custody by PID', async () => {
    const child = createFakeChildProcess(4248);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    let releaseMarker!: () => void;
    const persistAcceptedSpawnMarker = vi.fn(
      async () => await new Promise<void>((resolve) => {
        releaseMarker = resolve;
      }),
    );
    const oldAttachCleanup = vi.fn(async () => {});
    const replacementAttachCleanup = vi.fn(async () => {});
    const sessionAttachCleanupByKey = new Map();
    let pendingAttachCleanup: (() => Promise<void>) | null = oldAttachCleanup;
    const { createSpawnLifecycleCallbacks } = await import('./createSpawnLifecycleCallbacks');
    const realSpawnLifecycleCallbacks = createSpawnLifecycleCallbacks({
      connectedServicesBindingsRaw: {},
      catalogAgentId: 'opencode',
      materializationKey: 'materialization-old-spawn',
      hasConnectedServiceAuth: () => false,
      getSpawnResourceCleanupOnExit: () => null,
      onSpawnResourceCleanupArmed: vi.fn(),
      spawnResourceCleanupByKey: new Map(),
      getSessionAttachCleanup: () => pendingAttachCleanup,
      setSessionAttachCleanup: (cleanup) => {
        pendingAttachCleanup = cleanup;
      },
      sessionAttachCleanupByKey,
      persistAcceptedSpawnMarker,
    });
    const consumeSessionAttachCleanupForSession = vi.fn(
      realSpawnLifecycleCallbacks.consumeSessionAttachCleanupForSession,
    );
    const registerConnectedServiceSpawnTarget = vi.fn(
      realSpawnLifecycleCallbacks.registerConnectedServiceSpawnTarget,
    );
    const registerSpawnResourceCleanupForSession = vi.fn(
      realSpawnLifecycleCallbacks.registerSpawnResourceCleanupForSession,
    );
    const spawnLifecycleCallbacks = {
      ...realSpawnLifecycleCallbacks,
      consumeSessionAttachCleanupForSession,
      registerConnectedServiceSpawnTarget,
      registerSpawnResourceCleanupForSession,
    };
    const params = {
      ...createParams(),
      spawnLifecycleCallbacks,
    };
    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await vi.waitFor(() => expect(persistAcceptedSpawnMarker).toHaveBeenCalledTimes(1));

    const replacementTracked = {
      trackingKey: sessionKeyForPid(params, 4248), pid: 4248,
      startedBy: 'daemon',
      happySessionId: 'PID-4248',
    };
    const replacementAwaiter = vi.fn();
    const replacementResolver = vi.fn();
    const replacementTimeout = setTimeout(() => {}, 60_000);
    params.trackedSessionsByKey.set(sessionKeyForPid(params, 4248), replacementTracked);
    params.spawnAwaiterByKey.set(sessionKeyForPid(params, 4248), replacementAwaiter);
    params.spawnResultResolverByKey.set(sessionKeyForPid(params, 4248), replacementResolver);
    params.spawnWebhookTimeoutByKey.set(sessionKeyForPid(params, 4248), replacementTimeout);
    sessionAttachCleanupByKey.set(sessionKeyForPid(params, 4248), replacementAttachCleanup);

    child.emit('exit', 1, null);

    expect(trackedForPid(params.trackedSessionsByKey, 4248)).toBe(replacementTracked);
    expect(params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4248))).toBe(replacementAwaiter);
    expect(params.spawnResultResolverByKey.get(sessionKeyForPid(params, 4248))).toBe(replacementResolver);
    expect(params.spawnWebhookTimeoutByKey.get(sessionKeyForPid(params, 4248))).toBe(replacementTimeout);
    expect(replacementAwaiter).not.toHaveBeenCalled();
    expect(replacementResolver).not.toHaveBeenCalled();

    releaseMarker();
    await expect(pending).resolves.toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
      errorMessage: 'Child process exited before session webhook (pid=4248, code=1, signal=null)',
      errorDetail: expect.objectContaining({ kind: 'launch_error', code: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK }),
    });
    expect(params.onChildExited).not.toHaveBeenCalled();
    expect(trackedForPid(params.trackedSessionsByKey, 4248)).toBe(replacementTracked);
    expect(params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4248))).toBe(replacementAwaiter);
    expect(params.spawnResultResolverByKey.get(sessionKeyForPid(params, 4248))).toBe(replacementResolver);
    expect(params.spawnWebhookTimeoutByKey.get(sessionKeyForPid(params, 4248))).toBe(replacementTimeout);
    expect(sessionAttachCleanupByKey.get(sessionKeyForPid(params, 4248))).toBe(replacementAttachCleanup);
    expect(consumeSessionAttachCleanupForSession).toHaveBeenCalledWith(sessionKeyForPid(params, 4248));
    expect(registerConnectedServiceSpawnTarget).not.toHaveBeenCalled();
    expect(registerSpawnResourceCleanupForSession).toHaveBeenCalledWith(sessionKeyForPid(params, 4248));
    expect(oldAttachCleanup).not.toHaveBeenCalled();
    expect(replacementAttachCleanup).not.toHaveBeenCalled();
    clearTimeout(replacementTimeout);
  });

  it('does not delegate an old child exit after marker publication when replacement custody owns the PID', async () => {
    const child = createFakeChildProcess(4249);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = createParams();

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await vi.waitFor(() => {
      expect(params.spawnLifecycleCallbacks.registerSpawnResourceCleanupForSession).toHaveBeenCalledWith(sessionKeyForPid(params, 4249));
    });

    const replacementTracked = {
      trackingKey: sessionKeyForPid(params, 4249), pid: 4249,
      startedBy: 'daemon',
      happySessionId: 'PID-4249',
    };
    const replacementAwaiter = vi.fn();
    const replacementResolver = vi.fn();
    const replacementTimeout = setTimeout(() => {}, 60_000);
    params.trackedSessionsByKey.set(sessionKeyForPid(params, 4249), replacementTracked);
    params.spawnAwaiterByKey.set(sessionKeyForPid(params, 4249), replacementAwaiter);
    params.spawnResultResolverByKey.set(sessionKeyForPid(params, 4249), replacementResolver);
    params.spawnWebhookTimeoutByKey.set(sessionKeyForPid(params, 4249), replacementTimeout);

    child.emit('exit', 1, null);

    await expect(pending).resolves.toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
      errorMessage: 'Child process exited before session webhook (pid=4249, code=1, signal=null)',
      errorDetail: expect.objectContaining({ kind: 'launch_error', code: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK }),
    });
    expect(params.onChildExited).not.toHaveBeenCalled();
    expect(trackedForPid(params.trackedSessionsByKey, 4249)).toBe(replacementTracked);
    expect(params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4249))).toBe(replacementAwaiter);
    expect(params.spawnResultResolverByKey.get(sessionKeyForPid(params, 4249))).toBe(replacementResolver);
    expect(params.spawnWebhookTimeoutByKey.get(sessionKeyForPid(params, 4249))).toBe(replacementTimeout);
    expect(replacementAwaiter).not.toHaveBeenCalled();
    expect(replacementResolver).not.toHaveBeenCalled();
    clearTimeout(replacementTimeout);
  });

  afterEach(async () => {
    // Vitest rejects the action clock on timeout; it does not join the action.
    // Join its cancellation/OS cleanup before another row can reuse globals.
    try {
      await pendingCapturedCase;
    } finally {
      pendingCapturedCase = undefined;
      currentTestSignal = undefined;
      vi.useRealTimers();
      if (originalDebug === undefined) delete process.env.DEBUG;
      else process.env.DEBUG = originalDebug;
      if (originalOomScoreAdjustment === undefined) {
        delete process.env.HAPPIER_DAEMON_SPAWNED_CHILD_OOM_SCORE_ADJ;
      } else {
        process.env.HAPPIER_DAEMON_SPAWNED_CHILD_OOM_SCORE_ADJ = originalOomScoreAdjustment;
      }
      if (originalSessionWebhookTimeoutMs === undefined) {
        delete process.env.HAPPIER_DAEMON_SESSION_WEBHOOK_TIMEOUT_MS;
      } else {
        process.env.HAPPIER_DAEMON_SESSION_WEBHOOK_TIMEOUT_MS = originalSessionWebhookTimeoutMs;
      }
      if (originalHappyHomeDir === undefined) {
        delete process.env.HAPPIER_HOME_DIR;
      } else {
        process.env.HAPPIER_HOME_DIR = originalHappyHomeDir;
      }
      if (originalServerUrl === undefined) {
        delete process.env.HAPPIER_SERVER_URL;
      } else {
        process.env.HAPPIER_SERVER_URL = originalServerUrl;
      }
      Object.defineProperty(process, 'platform', {
        configurable: true,
        value: originalPlatform,
      });
      vi.restoreAllMocks();
    }
  });

  it('sanitizes provider credentials from stdout, stderr, exit diagnostics, and callbacks', async () => {
    const child = createFakeChildProcess(5152);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    process.env.DEBUG = '1';
    const rawSecret = 'provider-secret-42';
    const sanitizeDiagnosticText = vi.fn((value: string) => value.replaceAll(rawSecret, '[REDACTED]'));

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const params = { ...withCanonicalChildExitOwner(createParams()), sanitizeDiagnosticText };
    const resultPromise = spawnRegularProcessAndWaitForWebhook(params);

    await vi.waitFor(() => expect(mocks.spawnHappyCLI).toHaveBeenCalledTimes(1));
    child.stdout.emit('data', `stdout echoed ${rawSecret}`);
    child.stderr.emit('data', `stderr echoed ${rawSecret}`);
    child.emit('exit', 1, null);

    const result = await resultPromise;
    expect(JSON.stringify(result)).not.toContain(rawSecret);
    expect(JSON.stringify(params.logDebug.mock.calls)).not.toContain(rawSecret);
    expect(JSON.stringify(params.onChildExited.mock.calls)).not.toContain(rawSecret);
    expect(JSON.stringify(params.logDebug.mock.calls)).toContain('[REDACTED]');
    expect(sanitizeDiagnosticText).toHaveBeenCalled();
  });

  it('uses channel-scoped streaming sanitizers so chunk boundaries cannot expose provider credentials', async () => {
    const child = createFakeChildProcess(5153);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    process.env.DEBUG = '1';
    const rawSecret = 'provider-secret-42';
    const createStreamingSanitizer = () => createProviderRedactionLease({ values: [rawSecret] }).createStreamingSanitizer();

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const params = { ...withCanonicalChildExitOwner(createParams()), createStreamingSanitizer };
    const resultPromise = spawnRegularProcessAndWaitForWebhook(params);

    await vi.waitFor(() => expect(mocks.spawnHappyCLI).toHaveBeenCalledTimes(1));
    child.stdout.emit('data', 'stdout provider-sec');
    child.stdout.emit('data', 'ret-42 done');
    child.stderr.emit('data', 'stderr provider-');
    child.stderr.emit('data', 'secret-42 done');
    child.emit('exit', 1, null);

    const result = await resultPromise;
    expect(JSON.stringify(result)).not.toContain(rawSecret);
    expect(JSON.stringify(params.logDebug.mock.calls)).not.toContain(rawSecret);
    expect(JSON.stringify(params.onChildExited.mock.calls)).not.toContain(rawSecret);
    expect(JSON.stringify(params.logDebug.mock.calls)).toContain('[REDACTED]');
  });

  it.each([false, true])('retains typed redacted child exit diagnostics through startup custody and Action results (early=%s)', async (early) => {
    const child = createFakeChildProcess(5150);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = withCanonicalChildExitOwner(createParams());
    let releaseMarker!: () => void;
    const markerHeld = new Promise<void>((resolve) => { releaseMarker = resolve; });
    if (early) params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(() => markerHeld);
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await vi.waitFor(() => expect(params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker).toHaveBeenCalledOnce());
    if (!early) await vi.waitFor(() => expect(params.spawnResultResolverByKey.has(sessionKeyForPid(params, 5150))).toBe(true));
    expect(child.stderr.listenerCount('data')).toBe(1);
    const privateValue = randomUUID();
    const missingBasename = early ? '缺少.js' : 'nacl-fast.js';
    const privatePath = early
      ? String.raw`C:\Users\person\project\node_modules\tweetnacl` + '\\' + missingBasename
      : '/private/person/project/node_modules/tweetnacl/nacl-fast.js';
    child.stderr.emit('data', `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '${privatePath}' imported from /private/person/project/main.mjs\npassword=${privateValue}\n${'stack frame\n'.repeat(5000)}`);
    child.emit('exit', 1, null);
    releaseMarker();
    const failure = await pending;
    expect(failure.type).toBe('error');
    if (failure.type !== 'error') throw new Error('Expected startup failure');
    const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(failure));
    const result = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
    }));
    expect(result).toMatchObject({ type: 'error', code: 'spawn_failed', retryable: true, launchError: {
      code: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
      childExit: { code: 1, signal: null, stderrHead: expect.stringContaining('ERR_MODULE_NOT_FOUND'),
        cause: { kind: 'module_not_found', specifierBasename: missingBasename } },
    } });
    const serialized = JSON.stringify(result);
    expect(serialized.includes(privateValue)).toBe(false);
    expect(serialized.includes(privatePath)).toBe(false);
    expect(serialized.includes('/private/person')).toBe(false);
    expect(serialized.includes(String.raw`C:\Users\person`)).toBe(false);
    expect(serialized).toContain('[REDACTED]');
    if (result.type !== 'error' || !('launchError' in result) || !result.launchError?.childExit?.stderrHead) throw new Error('Expected launch detail');
    expect(Buffer.byteLength(result.launchError.childExit.stderrHead, 'utf8')).toBeLessThanOrEqual(2_048);
    expect(params.spawnResultResolverByKey.size).toBe(0);
  });

  it.each([
    { identity: 'member B', code: 'agent_startup_failed', failureReason: 'unclassified_provider_error' },
    { identity: 'shared happier-agent', code: 'EACCES', failureReason: 'permission_denied' },
  ] as const)('retains the runner failure cause through the public spawn result for $identity', async ({ identity, code, failureReason }) => {
    const child = createFakeChildProcess(5154);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = withCanonicalChildExitOwner(createParams());
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await vi.waitFor(() => expect(params.spawnResultResolverByKey.has(sessionKeyForPid(params, 5154))).toBe(true));
    child.stderr.emit('data', 'startup warning\n'.repeat(5000));
    const failureCause = { code, phase: 'client_start' as const, failureReason };
    const output = vi.spyOn(console, 'error').mockImplementation((...values: unknown[]) => {
      // The OS stream is the only replaced boundary: run the real runner
      // failure producer, daemon capture/custody and strict public projections.
      const record = `${values.join(' ')}\n`;
      const split = Math.floor(record.length / 2);
      child.stderr.emit('data', record.slice(0, split));
      child.stderr.emit('data', record.slice(split));
    });
    const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    try {
      expect(reportSessionRunnerFailure(new PluginError({ code: 'agent_startup_failed',
        message: `PRIVATE_${identity}_BODY`, details: { failureCause, path: '/PRIVATE_HOME', token: 'PRIVATE_TOKEN' } }))).toBe(1);
    } finally {
      output.mockRestore(); log.mockRestore(); fatal.mockRestore();
    }
    // The final failure record must survive a traceback filling the tail.
    child.stderr.emit('data', 'stack frame\n'.repeat(5000));
    child.emit('exit', 1, null);
    const failure = await pending;
    if (failure.type !== 'error') throw new Error('Expected runner startup failure');
    const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(failure));
    const result = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
    }));
    expect(result).toMatchObject({ type: 'error', code: 'spawn_failed', launchError: { failureCause } });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|member B|shared happier-agent/);
    expect(params.spawnResultResolverByKey.size).toBe(0);
  });

  it.each([
    'connected_account_purpose_catalog_unavailable',
    'connected_services_default_settings_invalid',
    'provider_catalog_unavailable',
  ] as const)('retains default launch refusal %s from runner through spawn custody to the Action', async reason => {
    const child = createFakeChildProcess(5155);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = withCanonicalChildExitOwner(createParams());
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await vi.waitFor(() => expect(params.spawnResultResolverByKey.has(sessionKeyForPid(params, 5155))).toBe(true));
    const output = vi.spyOn(console, 'error').mockImplementation((...values: unknown[]) => {
      const record = `${values.join(' ')}\n`;
      const split = Math.floor(record.length / 2);
      child.stderr.emit('data', record.slice(0, split));
      child.stderr.emit('data', record.slice(split));
    });
    const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    try {
      reportSessionRunnerFailure(new ConnectedServicesDefaultUnavailableError(reason, 'purpose_binding', 'unreachable'));
    } finally {
      output.mockRestore(); log.mockRestore(); fatal.mockRestore();
    }
    child.stderr.emit('data', 'stack frame\n'.repeat(5000));
    child.emit('exit', 1, null);
    const failure = await pending;
    if (failure.type !== 'error') throw new Error('Expected default launch refusal');
    const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(failure));
    const result = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
    }));
    expect(result).toMatchObject({ type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { code: reason, failureCause: { code: reason,
        ...(reason === 'provider_catalog_unavailable' ? {} : { phase: 'authentication', connectedServicesDefault: {
          v: 1, source: 'account_default', reason, phase: 'purpose_binding', catalogReason: 'unreachable',
        } }),
      } },
    });
    expect(params.spawnResultResolverByKey.size).toBe(0);
  });

  it.each(['broker_unavailable', 'resource_forbidden', 'resource_unavailable'] as const)('preserves %s from runner construction through pre-webhook exit classification', async code => {
    const child = createFakeChildProcess(5156);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = withCanonicalChildExitOwner(createParams());
    const pending = spawnRegularProcessAndWaitForWebhook(params);
    await vi.waitFor(() => expect(params.spawnResultResolverByKey.has(sessionKeyForPid(params, 5156))).toBe(true));
    const output = vi.spyOn(console, 'error').mockImplementation((...values: unknown[]) => {
      const record = `${values.join(' ')}\n`;
      const split = Math.floor(record.length / 2);
      child.stderr.emit('data', record.slice(0, split));
      child.stderr.emit('data', record.slice(split));
    });
    const log = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    try {
      expect(reportSessionRunnerFailure(sanitizeNativeAgentSessionBoundaryError(new SessionTeamCredentialLaunchUnavailableError(code), true))).toBe(1);
    } finally {
      output.mockRestore(); log.mockRestore(); fatal.mockRestore();
    }
    child.stderr.emit('data', 'private unrelated traceback\n'.repeat(5000));
    child.emit('exit', 1, null);
    const failure = await pending;
    if (failure.type !== 'error') throw new Error('Expected runner construction failure');
    const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(failure));
    const result = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
      errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
    }));
    const requestId = 'original-broker-input';
    const queue = [{ localId: requestId, messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' },
      deliveryStatus: { status: 'queued' }, content: { t: 'plain', v: 'original input' } }];
    const rawSession = createSessionRecordFixture({ id: 'session-1', encryptionMode: 'plain',
      metadataLayoutVersion: 0, metadata: JSON.stringify({ machineId: 'machine-1', path: params.directory,
        flavor: 'codex', codexSessionId: 'native-1' }), pendingCount: 1, pendingVersion: 1,
      pendingActivationAuthorization: { requestId, requestedAt: 10, status: 'waiting' } });
    const writes: string[] = [];
    const home = createServer((request, response) => {
      response.setHeader('Content-Type', 'application/json');
      if (request.method !== 'GET') writes.push(request.url ?? '');
      if (request.method === 'GET' && request.url === '/v2/sessions/session-1') {
        response.end(JSON.stringify({ session: rawSession }));
      } else if (request.method === 'GET' && request.url === '/v2/sessions/session-1/pending') {
        response.end(JSON.stringify({ pending: queue }));
      } else if (request.method === 'GET' && request.url === '/v1/account/encryption/currentness') {
        response.end(JSON.stringify({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
      } else if (request.method === 'POST' && request.url?.startsWith('/v2/sessions/session-1/pending/activation/fail')) {
        response.end(JSON.stringify({ ok: true, didFail: true }));
      } else { response.statusCode = 404; response.end('{}'); }
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    try {
      const address = home.address();
      if (!address || typeof address === 'string') throw new Error('Expected the fixture Home listener');
      const activation = await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () => activatePendingInactiveSession({
        credentials: { token: `broker-construction-${code}`, encryption: null }, machineId: 'machine-1',
        sessionId: 'session-1', requestId, pendingVersion: 1, spawnSessionForInternalResume: async () => failure,
      }));
      expect(activation).toMatchObject(code === 'broker_unavailable'
        ? { status: 'not-needed', reason: 'spawn-retryable' } : { status: 'rejected', reason: 'spawn-rejected' });
      expect(writes).toHaveLength(code === 'broker_unavailable' ? 0 : 1);
      expect(queue[0]).toMatchObject({ localId: requestId, deliveryStatus: { status: 'queued' } });
    } finally { await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve())); }
    expect(result).toMatchObject({ type: 'error', code: 'spawn_failed', launchError: { code,
      failureCause: { code, phase: 'authentication', failureReason: 'unknown' } } });
    expect(isSessionSpawnBrokerUnavailable(response)).toBe(code === 'broker_unavailable');
    expect(params.spawnResultResolverByKey.size).toBe(0);
  });

  it('observes a real child exit through stderr capture and strict daemon-to-Action projection', async () => {
    const child = spawn(process.execPath, ['-e', "process.stdin.once('data', () => { process.stderr.write('startup runtime unavailable\\n'); process.exit(23); });"], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const closed = once(child, 'close');
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    const params = withCanonicalChildExitOwner(createParams());
    try {
      const pending = spawnRegularProcessAndWaitForWebhook(params);
      await vi.waitFor(() => expect(params.spawnResultResolverByKey.has(sessionKeyForPid(params, child.pid!))).toBe(true));
      child.stdin!.end('go\n');
      const failure = await pending;
      if (failure.type !== 'error') throw new Error('Expected real child startup failure');
      const response = SpawnSessionControlErrorResponseSchema.parse(projectSpawnSessionControlErrorResponse(failure));
      expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure({
        errorCode: response.errorCode!, errorMessage: response.error, errorDetail: response.errorDetail,
      }))).toMatchObject({ type: 'error', code: 'spawn_failed', retryable: true,
        launchError: { childExit: { code: 23, signal: null, stderrHead: 'startup runtime unavailable' } },
      });
      expect(params.spawnResultResolverByKey.size).toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
    }
  });

  it('captures a redacted stderr tail when a child exits before the session webhook', async () => {
    const child = createFakeChildProcess(5151);
    mocks.spawnHappyCLI.mockReturnValueOnce(child);

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const params = createParams();
    params.onChildExited.mockImplementation(async (pid) => {
      untrackProcess(params, pid);
    });

    const resultPromise = spawnRegularProcessAndWaitForWebhook(params);

    await vi.waitFor(() => {
      expect(mocks.spawnHappyCLI).toHaveBeenCalledTimes(1);
    });
    child.stderr.emit(
      'data',
      [
        'startup phase one',
        'authorization: bearer sk-secretsecretsecretsecretsecret',
        'fatal: missing configured provider runtime',
      ].join('\n'),
    );
    child.emit('exit', 1, null);

    const result = await resultPromise;
    expect(result.type).toBe('error');
    if (result.type !== 'error') {
      throw new Error('Expected child pre-webhook exit to return a spawn error');
    }
    expect(result).toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
      errorMessage: expect.stringContaining('fatal: missing configured provider runtime'),
      errorDetail: expect.objectContaining({ kind: 'launch_error', code: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK }),
    });
    expect(result.errorMessage).toContain('recent stderr:');
    expect(result.errorMessage).toContain('[REDACTED]');
    expect(result.errorMessage).not.toContain('sk-secretsecretsecretsecretsecret');
    expect(params.onChildExited).toHaveBeenCalledWith(5151, expect.objectContaining({
      reason: 'process-exited-before-webhook',
      code: 1,
      signal: null,
      stderrTail: expect.stringContaining('fatal: missing configured provider runtime'),
    }));
  });

  it.skipIf(originalPlatform === 'win32').each([false, true])('cancels the exact regular launch when the webhook deadline expires (late marker rejection %s)', async (lateRejection) => {
    const { child, pid } = await spawnDetachedStartupFixture();
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    process.env.HAPPIER_DAEMON_SESSION_WEBHOOK_TIMEOUT_MS = '10';

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const params = createParams();
    params.onChildExited.mockImplementation(async (pid) => {
      untrackProcess(params, pid);
    });
    let tracked: TrackedSession | undefined;
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(async (session) => {
      tracked = session;
      if (lateRejection) {
        await vi.waitFor(() => expect(session.sessionWebhookTimedOutAtMs).toEqual(expect.any(Number)));
        throw new Error('marker unavailable after expiry');
      }
    });

    const pending = spawnRegularProcessAndWaitForWebhook({
      ...params,
    });
    await expect(pending).resolves.toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      errorMessage: `Session webhook timeout for PID ${pid}`,
    });
    expect(child.signalCode).toBe('SIGTERM');
    expect(params.cleanupSpawnResources).toHaveBeenCalledOnce();
    expect(params.onChildExited).toHaveBeenCalledOnce();
    expect(
      params.cleanupSpawnResources.mock.invocationCallOrder[0],
    ).toBeLessThan(
      params.onChildExited.mock.invocationCallOrder[0]!,
    );
    expect(tracked).toEqual(expect.objectContaining({
      sessionWebhookTimedOutAtMs: expect.any(Number),
    }));
  });

  it.skipIf(originalPlatform === 'win32').each([false, true])('retains regular startup custody when canonical exit cleanup is incomplete (late marker rejection %s)', async (lateRejection) => {
    const { child, pid } = await spawnDetachedStartupFixture();
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    process.env.HAPPIER_DAEMON_SESSION_WEBHOOK_TIMEOUT_MS = '10';
    const { spawnRegularProcessAndWaitForWebhook } =
      await import('./spawnRegularProcessAndWaitForWebhook');
    const params = createParams();
    params.onChildExited.mockImplementation(async () => undefined);
    if (lateRejection) {
      params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker.mockImplementationOnce(async (session) => {
        await vi.waitFor(() => expect(session.sessionWebhookTimedOutAtMs).toEqual(expect.any(Number)));
        throw new Error('marker unavailable after expiry');
      });
    }

    await expect(spawnRegularProcessAndWaitForWebhook(params)).resolves.toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      errorMessage: `Session webhook timeout for PID ${pid}`,
    });
    expect(child.signalCode).toBe('SIGTERM');
    expect(params.onChildExited).toHaveBeenCalledTimes(2);
    expect(params.onChildExited).toHaveBeenNthCalledWith(1, pid, expect.objectContaining({
      reason: 'process-exited', signal: 'SIGTERM',
    }));
    expect(params.onChildExited).toHaveBeenNthCalledWith(2, pid, expect.objectContaining({
      reason: 'startup-cancelled-before-ack',
    }));
    expect(trackedForPid(params.trackedSessionsByKey, pid)).toEqual(
      expect.objectContaining({ pid }),
    );
  });

  it.skipIf(originalPlatform === 'win32')('reports timeout and retires once when canonical activation outlives the startup deadline', async () => {
    const { child, pid } = await spawnDetachedStartupFixture();
    mocks.spawnHappyCLI.mockReturnValueOnce(child);
    process.env.HAPPIER_DAEMON_SESSION_WEBHOOK_TIMEOUT_MS = '25';
    let resumeActivation!: () => void;
    const activationPaused = new Promise<void>((resolve) => {
      resumeActivation = resolve;
    });
    let announceActivation!: () => void;
    const activationEntered = new Promise<void>((resolve) => { announceActivation = resolve; });
    const activationStarted = vi.fn(() => announceActivation());
    let announceMarker!: () => void;
    const markerStarted = new Promise<void>((resolve) => { announceMarker = resolve; });
    const params = createParams();
    params.onChildExited.mockImplementation(async (pid) => {
      untrackProcess(params, pid);
    });
    params.spawnLifecycleCallbacks.persistAcceptedSpawnMarker
      .mockImplementationOnce(async (tracked) => {
        tracked.activateConnectedAccountSessionBindingOnCanonicalSession =
          vi.fn(async () => {
            activationStarted();
            await activationPaused;
            return null;
          });
        announceMarker();
      });
    const onTrackedSessionReady = vi.fn(async () => undefined);
    const { spawnRegularProcessAndWaitForWebhook } =
      await import('./spawnRegularProcessAndWaitForWebhook');
    const { createOnHappySessionWebhook } =
      await import('../sessions/onHappySessionWebhook');
    const onWebhook = createOnHappySessionWebhook({
      trackedSessionsByKey: params.trackedSessionsByKey,
      spawnAwaiterByKey: params.spawnAwaiterByKey,
      findHappyProcessByPidFn: async () => null,
      writeSessionMarkerFn: vi.fn(async () => undefined),
      onTrackedSessionReady,
    });

    const pending = spawnRegularProcessAndWaitForWebhook({
      ...params,
    });
    await markerStarted;
    expect(params.spawnAwaiterByKey.has(sessionKeyForPid(params, pid))).toBe(true);
    const tracked = trackedForPid(params.trackedSessionsByKey, pid);
    expect(tracked).toBeDefined();
    const canonicalWebhook = onWebhook(
      `session-${pid}`,
      {
        hostPid: pid,
        path: '/tmp/happier-project',
        startedBy: 'daemon',
      } as Metadata,
    );
    await activationEntered;
    expect(activationStarted).toHaveBeenCalledOnce();

    await expect(pending).resolves.toEqual({
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      errorMessage: `Session webhook timeout for PID ${pid}`,
    });
    expect(child.signalCode).toBe('SIGTERM');

    resumeActivation();
    await expect(canonicalWebhook).rejects.toMatchObject({
      code: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
    });
    expect(params.onChildExited).toHaveBeenCalledOnce();
    expect(onTrackedSessionReady).not.toHaveBeenCalled();
    expect(params.spawnAwaiterByKey).toHaveLength(0);
    expect(params.spawnResultResolverByKey).toHaveLength(0);
    expect(params.spawnWebhookTimeoutByKey).toHaveLength(0);
  });

  it('applies the spawned child OOM score adjustment after a PID is available', async () => {
    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const params = createParams();

    const resultPromise = spawnRegularProcessAndWaitForWebhook(params);

    await vi.waitFor(() => {
      expect(mocks.writeFile).toHaveBeenCalledWith('/proc/4242/oom_score_adj', '321\n', 'utf8');
    });
    const awaiter = params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4242));
    expect(awaiter).toBeDefined();
    awaiter?.({
      trackingKey: sessionKeyForPid(params, 4242), startedBy: 'daemon',
      pid: 4242,
      happySessionId: 'session-1',
      spawnOptions: params.trackedSpawnOptions,
      directoryCreated: false,
    });

    await expect(resultPromise).resolves.toEqual({
      type: 'success',
      sessionId: 'session-1',
    });
  });

  it('uses daemon-issued child controls instead of ambient process env for regular child launch', async () => {
    process.env.HAPPIER_HOME_DIR = '/tmp/ambient-happier-home';
    process.env.HAPPIER_SERVER_URL = 'https://ambient.example.test';

    const { spawnRegularProcessAndWaitForWebhook } = await import('./spawnRegularProcessAndWaitForWebhook');
    const params = {
      ...createParams(),
      processEnv: {
        PATH: process.env.PATH,
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null',
        XDG_RUNTIME_DIR: '',
        HAPPIER_DAEMON_STARTUP_SOURCE: 'manual',
        HAPPIER_DAEMON_SPAWNED_CHILD_OOM_SCORE_ADJ: '321',
        HAPPIER_HOME_DIR: '/tmp/ambient-happier-home',
        HAPPIER_SERVER_URL: 'https://ambient.example.test',
      },
      extraEnvForChildWithMessage: {
        HAPPIER_HOME_DIR: '/tmp/daemon-happier-home',
        HAPPIER_SERVER_URL: 'https://daemon.example.test',
      },
    } as Parameters<typeof spawnRegularProcessAndWaitForWebhook>[0] & { processEnv: NodeJS.ProcessEnv };

    const resultPromise = spawnRegularProcessAndWaitForWebhook(params);

    await vi.waitFor(() => {
      expect(mocks.spawnHappyCLI).toHaveBeenCalled();
    });
    const launchOptions = mocks.spawnHappyCLI.mock.calls[0]?.[1] as { env?: NodeJS.ProcessEnv } | undefined;
    expect(launchOptions?.env?.HAPPIER_HOME_DIR).toBe('/tmp/daemon-happier-home');
    expect(launchOptions?.env?.HAPPIER_SERVER_URL).toBe('https://daemon.example.test');

    const awaiter = params.spawnAwaiterByKey.get(sessionKeyForPid(params, 4242));
    expect(awaiter).toBeDefined();
    awaiter?.({
      trackingKey: sessionKeyForPid(params, 4242), startedBy: 'daemon',
      pid: 4242,
      happySessionId: 'session-1',
      spawnOptions: params.trackedSpawnOptions,
      directoryCreated: false,
    });

    await expect(resultPromise).resolves.toEqual({
      type: 'success',
      sessionId: 'session-1',
    });
  });
});
