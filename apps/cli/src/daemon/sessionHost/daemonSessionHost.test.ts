import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { execFileSync } from 'node:child_process';
import { captureProcessBirthWitness, readProcessIdentityByPid } from '@/daemon/processIdentity';
import { EventEmitter, getEventListeners, once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { compileFunction, constants as vmConstants } from 'node:vm';

import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { resolveEntrypointIdentityFromLaunchSpec } from '../sessionRunnerRuntime/resolveRunnerEntrypointIdentity';
import { resolveSessionRunnerRuntimeState, resolveTrackedProcessVersionState } from '../sessionRunnerRuntime/resolveRuntimeState';

// Isolated Happier home: the host publishes its endpoint descriptor and the daemon its markers here.
const testHome = vi.hoisted(() => {
  const home = `${process.env.TMPDIR ?? '/tmp'}/happier-daemon-session-host-${process.pid}-${Date.now()}`;
  process.env.HAPPIER_HOME_DIR = home;
  // A Stop's exit deadline; the host process of these tests never disappears by itself.
  process.env.HAPPIER_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_MS = '200';
  return home;
});

/**
 * Process census at the OS boundary: every `happier session-host` launch is counted. The launched
 * "process" is this test process (pid = process.pid) running the real session host, so the daemon
 * side reaches it over the real owner-only endpoint with kernel peer identity (this process is both
 * the daemon and the host's trusted caller).
 */
const census = vi.hoisted(() => ({
  hostLaunches: 0,
  useHostSupervisor: false,
  runnerLaunches: 0,
  /** Runner-code preloads the hosts performed (a prestarted host loads the runner before its first Session). */
  runnerPreloads: 0,
  runtimePreloads: 0,
  typedCommandPreloads: 0,
  /** The environment each session host was launched with. */
  hostLaunchEnvironments: [] as Array<Record<string, string | undefined>>,
  startHost: null as null | (() => Promise<EventEmitter>),
  /** The launched host "processes" as the daemon sees them (exit = the host process died). */
  hostChildren: [] as Array<import('node:events').EventEmitter & Record<string, unknown>>,
}));

/**
 * Transport boundary, observed only: the sockets accepted by the host endpoint, so a test can
 * break every host connection the way a dying host process does.
 */
const hostSockets = vi.hoisted(() => new Set<import('node:net').Socket>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  // An ordinary computer's daemon runs outside the test host's jobs slice.
  return { ...actual, writeFile: vi.fn(actual.writeFile), readFile: (...args: Parameters<typeof actual.readFile>) => args[0] === '/proc/self/cgroup'
    ? Promise.resolve('0::/\n') : actual.readFile(...args) };
});
vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:net')>();
  return { ...actual, createServer: ((...args: unknown[]) => {
    const listener = args.find((arg): arg is (socket: import('node:net').Socket) => void => typeof arg === 'function');
    const options = args.find(arg => typeof arg === 'object' && arg !== null);
    const observed = (socket: import('node:net').Socket) => {
      hostSockets.add(socket);
      socket.once('close', () => hostSockets.delete(socket));
      listener?.(socket);
    };
    return options ? actual.createServer(options as import('node:net').ServerOpts, observed) : actual.createServer(observed);
  }) as typeof actual.createServer };
});

async function mockChildProcess(importOriginal: () => Promise<typeof import('node:child_process')>) {
  const actual = await importOriginal();
  return { ...actual, spawn: (...args: Parameters<typeof actual.spawn>) => {
    const argv = (args[1] ?? []) as readonly string[];
    if (argv.includes('session-host')) {
      census.hostLaunches += 1;
      census.hostLaunchEnvironments.push({ ...((args[2] as { env?: Record<string, string | undefined> } | undefined)?.env ?? {}) });
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      const stdout = new PassThrough();
      // A scoped launch uses a separate supervisor. READY still names the actual host.
      const pid = census.useHostSupervisor ? SUPERVISOR_PID : process.pid;
      Object.assign(child, { pid, exitCode: null, signalCode: null, stdout, stderr: new PassThrough(), kill: () => true });
      census.hostChildren.push(child);
      void census.startHost!().then(() => stdout.write(`happier-session-host-ready ${process.pid}\n`));
      return child as unknown as ReturnType<typeof actual.spawn>;
    }
    if (argv.some(arg => arg === 'codex')) {
      // A one-Session runner launch: counted, never started (it would be a real CLI process).
      census.runnerLaunches += 1;
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      Object.assign(child, { pid: process.pid, exitCode: null, signalCode: null,
        stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
      return child as unknown as ReturnType<typeof actual.spawn>;
    }
    return actual.spawn(...args);
  } };
}
vi.mock('node:child_process', mockChildProcess);
vi.mock('child_process', mockChildProcess);

const SUPERVISOR_PID = 2_000_001;
/** Signals at the OS boundary: a launched host is this test process, so an end of its pid is recorded, never sent. */
const endedHostProcesses = vi.hoisted(() => [] as unknown[]);
vi.mock('@/processes/terminate/terminateProcessTree', async (original) => {
  const actual = await original<typeof import('@/processes/terminate/terminateProcessTree')>();
  return { ...actual, terminateProcessTree: (async (...args: [never, never]) => {
    const input: unknown = args[0];
    const target = input && typeof input === 'object' && 'targets' in input && Array.isArray(input.targets) ? input.targets[0] as { pid: number } : null;
    if (target?.pid !== process.pid) return await actual.terminateProcessTree(...args);
    // A recorded signal to a host without an endpoint must leave other generations' sockets alone.
    endedHostProcesses.push(input);
    return { status: 'complete', outcomes: [{ pid: target.pid, outcome: 'ended' }] };
  }) as typeof actual.terminateProcessTree };
});
const peerHelper = vi.hoisted(() => ({ path: null as string | null }));
vi.mock('@/subprocess/supervision/processCustody', async (original) => ({
  ...(await original<typeof import('@/subprocess/supervision/processCustody')>()),
  resolveProcessCustodyPeerIdentityExecutable: () => peerHelper.path,
}));

import type { Metadata } from '@/api/types';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { initializeBackendRunSession } from '@/agent/runtime/initializeBackendRunSession';
import { reportSessionToDaemonIfRunning } from '@/agent/runtime/startupSideEffects';
import { readSessionPreparationFailureDiagnostic } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { notifyDaemonSessionStarted } from '@/daemon/controlClient';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { startSessionHost } from '@/agent/runtime/lifecycle/sessionHost';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { createLifecycleParams } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { addLocalSessionHostSession, readLocalSessionHostLiveWork } from '@/session/transport/rpc/localSessionRpcChannel';

import { createOwnerOnlyLocalEndpoint, resolveOwnerOnlySocketRoot } from '@/utils/ipc/ownerOnlyLocalEndpoint';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';

import { createDaemonControlApp } from '../controlServer';
import { throwIfDaemonStopRefused } from '../controlClientCore';
import { AGENT_RUNTIME_DAEMON_SERVICES_PATH } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createDaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { createSessionStartupReadinessHandler } from '../startup/sessionStartupReadiness';
import { createOnHappySessionWebhook } from '../sessions/onHappySessionWebhook';
import { mintSessionTrackingKey, parseSessionTrackingKey, SESSION_TRACKING_KEY_ENV, type SessionTrackingKey } from '../sessions/sessionTrackingKey';
import { createSpawnLifecycleCallbacks } from '../spawn/createSpawnLifecycleCallbacks';
import { persistAcceptedSpawnMarker } from '../spawn/persistAcceptedSpawnMarker';
import { spawnRegularProcessAndWaitForWebhook } from '../spawn/spawnRegularProcessAndWaitForWebhook';
import { DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS } from '../spawn/waitForSessionWebhook';
import type { TrackedSession } from '../types';
import type { ChildExit } from '../sessions/onChildExited';

import { bindHostedSessionLiveWork, onHostedSessionHandover, readHostedSessionScope, sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { SessionHost } from '@/agent/runtime/lifecycle/sessionHost';
import { SESSION_HOLDER_ADOPT_ENV_KEY } from '@/subprocess/supervision/sessionHolder';
import { endLocalSessionHostSession, hasLocalSessionHostEndpoint, holdLocalSessionHost, SESSION_HOST_HANDOVER_EXIT_CODE, type SessionHostLaunchRecordV1 } from '@/session/transport/rpc/localSessionRpcChannel';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { createAgentRuntimeDaemonServiceAuthorityPath, createRunnerAgentSessionBootstrapAuthorization,
  publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { SessionHostLaunchAccountChangedError } from '@/agent/runtime/lifecycle/sessionHostCredentialHold';
import { PLUGIN_MANIFEST as codexManifest } from '../../../../../packages/plugins/codex/src/manifest';

import { createSessionRunnerRespawnManager } from '../processSupervision/sessionRunnerRespawn';
import { createSparedHeldAgentCustody } from '../processSupervision/sparedHeldAgents';
import { createEndOwnerRemainder, type OwnerRemainderPort } from '../processes/endOwnerRemainder';
import { createOnChildExited } from '../sessions/onChildExited';

import { createDaemonSessionHost, createSessionHostPlacement } from './daemonSessionHost';
import { requestConnectedServiceSessionRestartSignal } from '../connectedServices/sessionAuthSwitch/requestConnectedServiceSessionRestartSignal';
import axios from 'axios';
import { createAccountScopedCryptoMaterialSnapshotV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createStopSession } from '../sessions/stopSession';
import { createSessionProcessActionLifecycle } from '../sessions/sessionProcessActionLifecycle';
import { createBeforeShutdownDrain } from '../lifecycle/createBeforeShutdownDrain';
import { startDaemonHeartbeatLoop } from '../lifecycle/heartbeat';
import { resolveComparableCliVersion } from '../resolveComparableCliVersion';
import { startManagedProviderConsumerApplication } from '@/providers/broker/managedProviderConsumerApplication';
import { createProviderLaunchResourceScope, type ProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { registerSessionSpawnResourceCleanup, retireUpstreamAuthorityBeforeProcessStop, type SpawnResourceCleanupByKey } from '../sessions/cleanupSessionResources';
import { createSessionSecretRequestTargetResolver } from '../sessions/sessionSecretRequests';
import { projectSpawnValidationFailure, SPAWN_SESSION_ERROR_CODES, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { retireExactTerminalControlServiceability, retireStoppedPlainRunnerControlServiceability } from '../sessions/retireTerminalControlServiceability';
import { waitForTrackedRunnerProcessesExit } from '../sessions/waitForTrackedRunnerProcessesExit';
import { readSessionMarker, writeSessionMarker } from '../sessionRegistry';
import { buildTrackedSessionFromMarker } from '../sessions/trackedSessionFromMarker';
import { resolveSessionRunnerRestartEligibility } from '../sessionRunnerRuntime/resolveRestartEligibility';
import { reportSessionRunnerFailure } from '@/cli/resolveSessionRunnerFailureExitCode';
import { bindHostedSessionStop, endSessionCommand } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { formatProcessOwnerTag, resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { createHappierLinuxScopeName } from '../platform/linux/systemdUserResourceGovernor';
import { createProcessOwnershipRuntime } from '../processes/ownership/processOwnershipRuntime';
import { listHappierProcessRoots } from '../processes/roots/listHappierProcessRoots';
import { createReadGuardFacts } from '../guard/readGuardFacts';
import { planGuard, planIdleSessions } from '../guard/guardPlanner';
import { evaluateSessionEligibility } from '../guard/sessionEligibility';
import { normalizeLocalServiceScan } from '../local/services/inventory/scanner';
import { MachineGuardPolicyV1Schema } from '@happier-dev/protocol/machines/guard/guardPolicyV1';

function resolvePeerHelper(): string {
  const staged = resolveProcessCustodySupportExecutable(process.platform);
  if (staged) {
    try { execFileSync(staged, ['peer-identity'], { stdio: 'ignore', timeout: 10_000 }); return staged; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOEXEC' && code !== 'EACCES' && code !== 'ENOENT') return staged;
    }
  }
  const out = join(testHome, 'happier-process-custody-test');
  execFileSync('go', ['build', '-o', out, '.'], { cwd: resolvePath(__dirname, '../../../native/processcustody'), stdio: 'ignore', timeout: 600_000 });
  return out;
}

type InProcessHost = Readonly<{ process: EventEmitter; exit: ReturnType<typeof vi.fn<(code: number) => void>>; host: SessionHost }>;

/**
 * One daemon's view through the real spawn owner, report owner and daemon session host. Every
 * launched host runs in this process (see the child_process mock); each hosted runner command stays
 * in its turn until the test releases it, and records the Session environment it was added with.
 */
/** In-process hosts still serving at the end of a test (a real host is its own process). */
const liveInProcessHosts = new Set<InProcessHost>();

async function createHarness(startupFailure?: Error,
  readTrustedCaller: Parameters<typeof startSessionHost>[0]['readTrustedCaller'] = () => captureProcessBirthWitness(process.pid),
  runSessionCommand?: Parameters<typeof startSessionHost>[0]['runSessionCommand'],
  processEnv: NodeJS.ProcessEnv = {},
  processCommand = HOST_COMMAND,
  readReportedProcessIdentity: NonNullable<Parameters<typeof createOnHappySessionWebhook>[0]['readProcessIdentityByPidFn']> =
    async pid => ({ pid, processStartTimeMs: 1_000, command: processCommand }),
  moduleLoads: Readonly<{
    runner?: (hostIndex: number, phase: 'preload' | 'command') => Promise<unknown>;
    typedCommand?: () => Promise<unknown>;
  }> = {}) {
  peerHelper.path ??= resolvePeerHelper();
  const releaseSessions: Array<() => void> = [];
  const hostedEnvironments: Array<Readonly<Record<string, string | undefined>>> = [];
  const hostedLaunches: SessionHostLaunchRecordV1[] = [];
  const hosts: InProcessHost[] = [];
  census.startHost = async () => {
    const hostIndex = hosts.length;
    const hostProcess = new EventEmitter();
    const child = census.hostChildren.at(-1);
    // A host process that exits breaks every connection to it.
    const hostExit = vi.fn<(code: number) => void>(code => {
      for (const socket of hostSockets) socket.destroy();
      if (child && child.exitCode === null && child.signalCode === null) {
        child.exitCode = code;
        child.emit('exit', code, null);
      }
    });
    const host = await startSessionHost({
      runSessionCommand: async (argv, launch, bindInstalledAccountContact) => {
        hostedEnvironments.push({ ...sessionProcessEnvironment() });
        hostedLaunches.push(launch);
        if (moduleLoads.runner) await moduleLoads.runner(hostIndex, 'command');
        if (runSessionCommand) return await runSessionCommand(argv, launch, bindInstalledAccountContact);
        if (startupFailure) {
          endSessionCommand(reportSessionRunnerFailure(startupFailure));
          return;
        }
        const termination = registerRunnerTerminationHandlers({ process: hostProcess, exit: hostExit, onTerminate: () => undefined });
        // The runner's input consumer answers its own live work; this runner is idle.
        bindHostedSessionLiveWork(async () => ({ session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', settledAt: 1 }));
        await Promise.race([new Promise<void>((resolve) => { releaseSessions.push(resolve); }), termination.whenTerminated]);
        termination.dispose();
      },
      readTrustedCaller,
      preloadSessionRunner: async () => {
        census.runnerPreloads += 1;
        if (moduleLoads.runner) await moduleLoads.runner(hostIndex, 'preload');
      },
      preloadSessionRuntime: async () => { census.runtimePreloads += 1; },
      preloadTypedCommand: async () => {
        census.typedCommandPreloads += 1;
        if (moduleLoads.typedCommand) await moduleLoads.typedCommand();
      },
      process: hostProcess,
      exit: hostExit,
    });
    const inProcess = { process: hostProcess, exit: hostExit, host };
    hosts.push(inProcess);
    liveInProcessHosts.add(inProcess);
    void host.whenEnded.then(() => liveInProcessHosts.delete(inProcess));
    return hostProcess;
  };

  const tracked = new Map<SessionTrackingKey, TrackedSession>();
  const accepted: TrackedSession[] = [];
  const awaiters = new Map<SessionTrackingKey, (session: TrackedSession) => void>();
  const resolvers = new Map<SessionTrackingKey, (result: SpawnSessionResult) => void>();
  const timeouts = new Map<SessionTrackingKey, NodeJS.Timeout>();
  const spawnResourceCleanupByKey: SpawnResourceCleanupByKey = new Map();
  const exits: Array<Readonly<{ pid: number; exit: ChildExit }>> = [];
  let observeExit: (pid: number, exit: ChildExit) => Promise<void> = async () => {};
  if (startupFailure) observeExit = createOnChildExited({ trackedSessionsByKey: tracked,
    spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => null });
  const onChildExited = async (pid: number, exit: ChildExit) => {
    exits.push({ pid, exit });
    await observeExit(pid, exit);
  };
  const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(testHome, 'device-local-key.json') });
  const createCallbacks = (resources?: ProviderLaunchResourceScope) => createSpawnLifecycleCallbacks({
    connectedServicesBindingsRaw: null, catalogAgentId: null, materializationKey: 'fixture',
    hasConnectedServiceAuth: () => false, getSpawnResourceCleanupOnExit: () => resources?.transfer() ?? null,
    onSpawnResourceCleanupArmed: () => {}, spawnResourceCleanupByKey,
    getSessionAttachCleanup: () => null, setSessionAttachCleanup: () => {}, sessionAttachCleanupByKey: new Map(),
    persistAcceptedSpawnMarker: async (session, options) => {
      accepted.push(session);
      await persistAcceptedSpawnMarker({ trackedSession: session, deviceLocalSecretStorage, ...options });
    },
  });
  const sessionHost = createDaemonSessionHost({
    processEnv: { ...process.env, HAPPIER_HOME_DIR: configuration.happyHomeDir, ...processEnv },
    directory: testHome,
    logDebug: () => {},
  });
  const report = createOnHappySessionWebhook({
    trackedSessionsByKey: tracked, spawnAwaiterByKey: awaiters,
    readProcessIdentityByPidFn: readReportedProcessIdentity,
    readCredentialsFn: async () => null,
  });
  // One spawn at a time, so each report reaches the Session that spawn just tracked.
  let spawnQueue: Promise<unknown> = Promise.resolve();
  type LaunchFacts = Pick<Parameters<typeof spawnRegularProcessAndWaitForWebhook>[0],
    'sessionHostLaunchAccount' | 'sessionHostRequesterSettings' | 'runnerAgentSessionBootstrapAuthorization' | 'revalidateBeforeCommit'>;
  const spawnSession = (sessionId: string, extraEnv: Record<string, string> = {}, launch: LaunchFacts = {}) => {
    const run = spawnQueue.then(() => spawnOneSession(sessionId, extraEnv, launch));
    spawnQueue = run.catch(() => undefined);
    return run;
  };
  const startSpawn = (extraEnv: Record<string, string> = {}, launch: LaunchFacts = {},
    existingSessionId = '', resources?: ProviderLaunchResourceScope, launchSignal?: AbortSignal,
    options: Parameters<typeof spawnRegularProcessAndWaitForWebhook>[0]['options'] = { directory: testHome }) =>
    spawnRegularProcessAndWaitForWebhook({
      args: ['codex', '--happy-starting-mode', 'remote', '--started-by', 'daemon'], directory: testHome, options, trackedSpawnOptions: options,
      normalizedExistingSessionId: existingSessionId, effectiveResume: '', directoryCreated: false, extraEnvForChildWithMessage: extraEnv,
      processEnv: { ...process.env, HAPPIER_HOME_DIR: configuration.happyHomeDir },
      trackedSessionsByKey: tracked, spawnAwaiterByKey: awaiters, spawnResultResolverByKey: resolvers, spawnWebhookTimeoutByKey: timeouts,
      resolveCanonicalTrackedSessionId: trackingKey => tracked.get(trackingKey)?.happySessionId ?? '',
      onChildExited,
      spawnLifecycleCallbacks: createCallbacks(resources), cleanupSpawnResources: () => resources?.retire(),
      logDebug: () => {}, warn: () => {},
      sessionHost,
      ...launch,
      launchSignal,
    });
  const spawnOneSession = async (sessionId: string, extraEnv: Record<string, string>, launch: LaunchFacts) => {
    const before = new Set([...tracked.keys(), ...accepted.map(session => session.trackingKey)]);
    const pending = startSpawn(extraEnv, launch);
    const record = await vi.waitFor(() => {
      const added = [...tracked.values(), ...accepted].find(session => !before.has(session.trackingKey));
      if (!added) throw new Error('Session not tracked yet');
      return added;
    }, { timeout: 60_000 });
    await record.acceptedSpawnMarkerGate;
    if (startupFailure) return { record, result: await pending };
    await report(sessionId, { hostPid: record.pid, path: testHome, startedBy: 'daemon' } as Metadata, undefined, undefined, record.trackingKey);
    await record.reportMarkerCustody?.pending;
    return { record, result: await pending };
  };
  return {
    tracked, exits, hosts, hostedEnvironments, hostedLaunches, releaseSessions, spawnSession, startSpawn, sessionHost, onChildExited,
    report, awaiters, resolvers, timeouts, spawnResourceCleanupByKey,
    setExitObserver: (observer: (pid: number, exit: ChildExit) => Promise<void>) => { observeExit = observer; },
    releaseAll: () => { for (const release of releaseSessions.splice(0)) release(); },
    /** Daemon restart: hand the reattached Sessions of a live host to this daemon's session host. */
    adoptReattached: (
      sessions: readonly TrackedSession[],
      isCurrentHost?: (tracked: TrackedSession) => boolean,
      onPersistedLifecycleRead?: () => void,
    ) =>
      sessionHost.adoptReattachedSessions({ trackedSessions: sessions, observeExit: onChildExited,
        readPersistedLifecycle: async () => {
          onPersistedLifecycleRead?.();
          return { metadata: {}, archivedAt: null };
        },
        stopReattachedSession: async () => { throw new Error('Unexpected Stop for a continuing Session'); },
        ...(isCurrentHost ? { isCurrentHost } : {}) }),
  };
}

async function startUnacknowledgedHostedSession(
  harness: Awaited<ReturnType<typeof createHarness>>, sessionId: string,
  extraEnv?: Record<string, string>, resources?: ProviderLaunchResourceScope,
) {
  const pending = harness.startSpawn(extraEnv, {}, sessionId, resources);
  const record = await vi.waitFor(() => {
    const current = [...harness.tracked.values()].find(session => session.happySessionId === sessionId);
    if (!current) throw new Error('Expected a tracked Session awaiting startup acknowledgement');
    return current;
  }, { timeout: 60_000 });
  await record.acceptedSpawnMarkerGate;
  return { pending, record };
}

function admitHostedCommandSecret(harness: Awaited<ReturnType<typeof createHarness>>, record: TrackedSession) {
  const accountId = 'hosted-command-secret-account';
  record.commandSecretCustody = { kind: 'local', accountId, stateRoot: testHome };
  const resolveTarget = createSessionSecretRequestTargetResolver({
    trackedSessions: harness.tracked, cleanup: harness.spawnResourceCleanupByKey,
    machineId: () => 'hosted-command-secret-machine', daemonAccountId: accountId, isQuiescing: () => false,
    registerTranscriptSecrets: async () => {},
  });
  const target = resolveTarget({ accountId, sessionId: record.happySessionId! });
  if (!target) throw new Error('Expected live Session to serve command secrets');
  return target;
}

async function deliverHostedCommandSecret(target: ReturnType<typeof admitHostedCommandSecret>) {
  const value = 'hosted-command-secret-fixture';
  const delivery = await target.deliver({ variable: 'API_TOKEN', value });
  expect(delivery).toMatchObject({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN' } });
  if (!delivery.ok || !delivery.result || typeof delivery.result !== 'object'
    || !('locator' in delivery.result) || typeof delivery.result.locator !== 'string') {
    throw new Error('Expected the Session command secret locator');
  }
  expect(await readFile(delivery.result.locator, 'utf8')).toBe(value);
  return delivery.result.locator;
}

const readInactiveExitMachine: Parameters<typeof createOnChildExited>[0]['getApiMachineForSessions'] = () => ({
  enqueueDaemonTerminalExactTurnEnd: async () => { throw new Error('Daemon terminal mutation custody is unavailable'); },
  captureMachineSessionTerminal: async (sessionId) => ({ v: 1, status: 'already_inactive', sessionId }),
  finalizeMachineSessionTerminal: async () => { throw new Error('Inactive Session cannot finalize again'); },
});

function observeHostedStartupExit(harness: Awaited<ReturnType<typeof createHarness>>) {
  return createOnChildExited({
    trackedSessionsByKey: harness.tracked, spawnResourceCleanupByKey: harness.spawnResourceCleanupByKey,
    sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: readInactiveExitMachine,
  });
}

/** The host process dies (SIGKILL): every host connection breaks and the daemon observes its exit. */
async function crashLatestHost(harness: Awaited<ReturnType<typeof createHarness>>, options: Readonly<{
  beforeExit?: () => Promise<void>;
  childExit?: Readonly<{ code: number | null; signal: NodeJS.Signals | null }>;
}> = {}): Promise<void> {
  for (const socket of hostSockets) socket.destroy();
  // The in-process stand-in stops serving (a dead process serves nothing) before its exit is seen.
  const inProcess = harness.hosts.at(-1)!;
  const child = census.hostChildren.at(-1)!;
  // Suppress the normal simulated exit while the fixture closes the host endpoint.
  child.signalCode = 'SIGKILL';
  inProcess.process.emit('SIGTERM');
  await inProcess.host.whenEnded;
  child.signalCode = null;
  const processKill = process.kill.bind(process);
  const processPresence = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === process.pid && signal === 0) throw Object.assign(new Error('Host process no longer exists'), { code: 'ESRCH' });
    return processKill(pid, signal);
  });
  try {
    await options.beforeExit?.();
  } finally {
    const { code, signal } = options.childExit ?? { code: null, signal: 'SIGKILL' };
    child.exitCode = code;
    child.signalCode = signal;
    child.emit('exit', code, signal);
    await Promise.resolve();
    processPresence.mockRestore();
  }
}

/** The crash tests release Stop by reporting the child exit, independent of fixture I/O time. */
function controlHostedStopDeadline() {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadline = new AbortController();
  const clock = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
    ms === configuration.daemonStopSessionWaitForExitMs ? deadline.signal : timeout(ms));
  return () => {
    clock.mockRestore();
    deadline.abort();
  };
}

function captureHeartbeat(
  daemon: Awaited<ReturnType<typeof createHarness>>,
  isHostMissing: () => boolean,
  isShuttingDown?: () => boolean,
) {
  let tick: (() => Promise<void>) | undefined;
  const setRealInterval = globalThis.setInterval;
  const clock = vi.spyOn(globalThis, 'setInterval').mockImplementation(handler => {
    tick = async () => { await handler(); };
    const inactiveInterval = setRealInterval(() => undefined, 60_000);
    clearInterval(inactiveInterval);
    return inactiveInterval;
  });
  try {
    const currentCliVersion = resolveComparableCliVersion({ fallbackVersion: '1.0.0' });
    startDaemonHeartbeatLoop({
      trackedSessionsByKey: daemon.tracked, spawnResourceCleanupByKey: daemon.spawnResourceCleanupByKey,
      sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => null, onChildExited: daemon.onChildExited,
      pidSafetyDependencies: {
        readProcessRunStateFn: async () => isHostMissing() ? 'dead' : 'servable',
        readProcessIdentityByPidFn: async pid => ({ pid, processStartTimeMs: 1_000, command: HOST_COMMAND }),
      },
      fileState: { pid: process.pid, httpPort: 8765, startedAt: Date.now(), startedWithCliVersion: currentCliVersion,
        daemonLogPath: join(testHome, 'daemon.log') },
      currentCliVersion, isShuttingDown,
    });
  } finally {
    clock.mockRestore();
  }
  if (!tick) throw new Error('Heartbeat interval missing');
  return tick;
}

const HOST_COMMAND = '/runtime/bin/happier session-host';

const terminalStartMarker = () => join(dirname(configuration.daemonStateFile), 'terminal-started');
const markerWrites = () => vi.mocked(writeFile).mock.calls
  .flatMap(([path], index) => path === terminalStartMarker() ? [vi.mocked(writeFile).mock.results[index]!.value] : []);

afterEach(async () => {
  census.useHostSupervisor = false;
  for (const inProcess of [...liveInProcessHosts]) {
    inProcess.process.emit('SIGTERM');
    await inProcess.host.whenEnded;
  }
  await Promise.allSettled(markerWrites());
  await rm(terminalStartMarker(), { force: true, recursive: true });
  vi.mocked(writeFile).mockClear();
});
afterAll(async () => {
  await rm(testHome, { recursive: true, force: true });
});

describe('session host launch', () => {
  it('refuses late child readiness and preserves the Resume nonce while the launcher retains custody', async () => {
    const sessionId = 'late-child-existing-session';
    const lateNonce = 'timed-out-resume';
    const freshNonce = 'new-resume';
    const cancellationRequested = Promise.withResolvers<void>();
    const finishLateCommand = Promise.withResolvers<void>();
    const finishOtherCommands = Promise.withResolvers<void>();
    type Report = Readonly<{
      trackingKey: string | undefined;
      replay: () => ReturnType<typeof notifyDaemonSessionStarted>;
      acknowledgement: NonNullable<ReturnType<typeof readHostedSessionScope>>['runnerDaemonReportAcknowledgedAt'];
      failure: unknown;
    }>;
    const lateReport = { send: Promise.withResolvers<boolean>(), completed: Promise.withResolvers<Report>() };
    const freshReport = { send: Promise.withResolvers<boolean>(), completed: Promise.withResolvers<Report>() };
    const stopSibling = vi.fn(async () => {});
    const controlToken = 'late-child-fixture';
    let controlPort: number | undefined;
    const harness = await createHarness(undefined, undefined, async () => {
      const fixtureRole = sessionProcessEnvironment().HAPPIER_TEST_HOSTED_WEBHOOK_ROLE;
      if (fixtureRole === 'sibling') {
        bindHostedSessionStop(stopSibling);
        await finishOtherCommands.promise;
        return;
      }
      const late = fixtureRole === 'late';
      if (late) bindHostedSessionStop(async () => { cancellationRequested.resolve(); });
      const report = late ? lateReport : freshReport;
      if (await report.send.promise) {
        const scope = readHostedSessionScope();
        if (!scope || controlPort === undefined) throw new Error('Missing fixture hosted scope or control listener');
        // The stand-in is already inside the hosted CLI command at runner bootstrap.
        scope.runnerBootstrapStartedAt = performance.now();
        const target = { pid: process.pid, httpPort: controlPort, controlToken };
        const metadata = createTestMetadata({ hostPid: process.pid, startedBy: 'daemon', happyHomeDir: testHome, path: testHome });
        let trackingKey: string | undefined;
        let replay: Report['replay'] | undefined;
        const failure = await reportSessionToDaemonIfRunning({ sessionId, metadata, requireDaemonAck: true }, {
          notifyDaemonSessionStartedFn: (id, snapshot, options) => {
            trackingKey = options?.trackingKey;
            const send = () => notifyDaemonSessionStarted(id, snapshot, { ...options, target });
            replay = send;
            return send();
          },
          sleepFn: async () => { throw new Error('A terminal readiness refusal should not be retried'); },
        }).catch((error: unknown) => error);
        if (!replay) throw new Error('Hosted runner did not send a startup report');
        report.completed.resolve({ trackingKey, replay, acknowledgement: scope.runnerDaemonReportAcknowledgedAt, failure });
      }
      // V8 leaves launch resources with the exact command until it reports End.
      await (late ? finishLateCommand : finishOtherCommands).promise;
    });
    const readyKeys: SessionTrackingKey[] = [];
    harness.setExitObserver(observeHostedStartupExit(harness));
    const app = createDaemonControlApp({
      getChildren: () => [...harness.tracked.values()], machineId: 'late-child-machine',
      stopSession: async () => ({ status: 'not_found' }), requestShutdown: () => {}, controlToken,
      spawnSession: async (request) => await harness.startSpawn(
        request.spawnNonce === lateNonce ? { HAPPIER_TEST_HOSTED_WEBHOOK_ROLE: 'late' } : {},
        {}, request.existingSessionId ?? '', undefined, undefined, request,
      ),
      onHappySessionWebhook: createSessionStartupReadinessHandler({
        onHappySessionWebhook: harness.report,
        ...(harness.sessionHost.isCurrentHostProcess
          ? { isCurrentSessionHostProcess: harness.sessionHost.isCurrentHostProcess } : {}),
        reconcileCanonicalReadiness: async () => {},
        reconcileFollowUp: async () => {
          const tracked = [...harness.tracked.values()].find((candidate) => candidate.happySessionId === sessionId);
          if (tracked) readyKeys.push(tracked.trackingKey);
        },
        onFollowUpError: (error) => { throw error; },
      }),
    });
    const headers = { 'x-happier-daemon-token': controlToken };
    const spawn = async (spawnNonce: string) => await app.inject({ method: 'POST', url: '/spawn-session', headers,
      payload: { directory: testHome, existingSessionId: sessionId, spawnNonce } });
    const waitForRegistered = async (spawnNonce: string, launchIndex: number) => await vi.waitFor(async () => {
      const tracked = [...harness.tracked.values()].find((candidate) => candidate.spawnOptions?.spawnNonce === spawnNonce);
      if (!tracked) throw new Error('Session not tracked yet');
      await tracked.acceptedSpawnMarkerGate;
      const reportedKey = harness.hostedEnvironments[launchIndex]?.[SESSION_TRACKING_KEY_ENV];
      if (reportedKey !== tracked.trackingKey) throw new Error('Session host has not started the exact command');
      return tracked;
    });
    try {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture control listener');
      controlPort = address.port;
      // Register an actual sibling under the same hosted process.
      const sibling = await harness.spawnSession('s4-live-sibling', { HAPPIER_TEST_HOSTED_WEBHOOK_ROLE: 'sibling' });
      expect(sibling.result).toMatchObject({ type: 'success', sessionId: 's4-live-sibling' });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const first = spawn(lateNonce);
      const late = await waitForRegistered(lateNonce, 1);
      await vi.advanceTimersByTimeAsync(DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS);
      vi.useRealTimers();
      await Promise.race([cancellationRequested.promise, first.then((response) => {
        throw new Error(`Spawn returned before the hosted command received Stop: ${response.statusCode}`);
      })]);
      expect(late.sessionWebhookTimedOutAtMs).toEqual(expect.any(Number));
      expect(harness.tracked.get(late.trackingKey)).toBe(late);
      expect(late.pid).toBe(sibling.record.pid);
      expect(late.hostedSession!.hasReportedCommandEnd()).toBe(false);

      lateReport.send.resolve(true);
      const refused = await lateReport.completed.promise;
      expect(refused.trackingKey).toBe(late.trackingKey);
      expect.soft(refused.acknowledgement).toBeUndefined();
      expect.soft(readSessionPreparationFailureDiagnostic(refused.failure)).toMatchObject({
        failureCause: { code: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT },
      });
      expect.soft(readyKeys).toEqual([]);
      const resolution = await app.inject({ method: 'POST', url: '/spawn-session/resolve', headers,
        payload: { spawnNonce: lateNonce } });
      expect.soft(resolution.json()).toEqual({ success: true, status: 'pending' });
      const replay = await spawn(lateNonce);
      expect.soft(replay.statusCode, replay.body).toBe(202);
      expect(late.hostedSession!.hasReportedCommandEnd()).toBe(false);
      expect(harness.tracked.get(late.trackingKey)).toBe(late);

      finishLateCommand.resolve();
      const [timedOut] = await Promise.all([first, late.hostedSession!.observed]);
      expect(timedOut.statusCode, timedOut.body).toBe(202);
      expect(timedOut.json()).toMatchObject({ status: 'pending', errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT });
      expect(late.hostedSession!.hasReportedCommandEnd()).toBe(true);
      expect(harness.tracked.has(late.trackingKey)).toBe(false);
      expect(stopSibling).not.toHaveBeenCalled();
      expect(harness.tracked.get(sibling.record.trackingKey)).toBe(sibling.record);
      expect(harness.hosts[0]!.host.watchSession(sibling.record.trackingKey)).not.toBeNull();

      const siblingMetadata = sibling.record.happySessionMetadataFromLocalWebhook;
      expect.soft(await refused.replay()).toMatchObject({ httpStatus: 503, errorCode: 'session_startup_reconciliation_failed' });
      expect.soft(sibling.record.happySessionId).toBe('s4-live-sibling');
      expect.soft(sibling.record.happySessionMetadataFromLocalWebhook).toBe(siblingMetadata);
      expect.soft(sibling.record.spawnStartupReadinessFailure).toBeUndefined();

      const next = spawn(freshNonce);
      const fresh = await waitForRegistered(freshNonce, 2);
      freshReport.send.resolve(true);
      const accepted = await freshReport.completed.promise;
      expect(accepted.trackingKey).toBe(fresh.trackingKey);
      expect(accepted.failure).toBeUndefined();
      expect(accepted.acknowledgement).toMatchObject({ sessionId });
      const recovered = await next;
      expect(recovered.statusCode, recovered.body).toBe(200);
      expect(recovered.json()).toMatchObject({ success: true, sessionId });
      expect(readyKeys).toContain(fresh.trackingKey);

      finishOtherCommands.resolve();
      await Promise.all([sibling.record.hostedSession!.observed, fresh.hostedSession!.observed]);
      expect(harness.tracked.size).toBe(0);
      expect(harness.sessionHost.isRunning?.()).toBe(true);
      expect.soft(await refused.replay()).toMatchObject({ httpStatus: 503, errorCode: 'session_startup_reconciliation_failed' });
      expect.soft(harness.tracked.size).toBe(0);
    } finally {
      vi.useRealTimers();
      lateReport.send.resolve(false);
      freshReport.send.resolve(false);
      finishLateCommand.resolve();
      finishOtherCommands.resolve();
      await app.close();
    }
  }, 60_000);

  it('ends cancelled prestart and Add waits while a second Add joins the same cold host', async () => {
    const harness = await createHarness();
    const startHost = census.startHost!;
    const allowReady = Promise.withResolvers<void>();
    census.startHost = async () => {
      await allowReady.promise;
      return await startHost();
    };
    const launchesBefore = census.hostLaunches;
    const controller = new AbortController();
    const add = (trackingKey: string, signal?: AbortSignal) =>
      harness.sessionHost.addSession({ trackingKey, argv: ['codex'], env: {}, cwd: testHome }, undefined, signal);
    const intent = new AbortController();
    const held = harness.sessionHost.prestart(intent.signal);
    const cancelled = add('cancelled-cold', controller.signal);
    const surviving = add('surviving-cold');
    let cancelledStatus: string | undefined;
    let prestartEnded = false;
    void cancelled.then(result => { cancelledStatus = result.status; });
    void held.then(() => { prestartEnded = true; });
    try {
      await vi.waitFor(() => expect(census.hostLaunches).toBe(launchesBefore + 1));
      controller.abort();
      intent.abort();
      await vi.waitFor(() => {
        expect(cancelledStatus).toBe('cancelled');
        expect(prestartEnded).toBe(true);
      });
      expect(getEventListeners(intent.signal, 'abort')).toHaveLength(0);
      allowReady.resolve();
      const added = await surviving;
      expect(added.status).toBe('added');
      expect(census.hostLaunches).toBe(launchesBefore + 1);
      expect(harness.hosts[0]!.host.watchSession('cancelled-cold')).toBeNull();
      expect(harness.hosts[0]!.host.watchSession('surviving-cold')).not.toBeNull();
    } finally {
      intent.abort();
      allowReady.resolve();
      await Promise.all([held, cancelled, surviving]);
      harness.releaseAll();
    }
  });

  it('honors a retired launch admission after a cold Session host becomes ready', async () => {
    const harness = await createHarness(new Error('Retired runner reached the host'));
    const startHost = census.startHost!;
    const allowReady = Promise.withResolvers<void>();
    const hostStarting = Promise.withResolvers<void>();
    const refusal = projectSpawnValidationFailure('intent_changed');
    let retired = false;
    census.startHost = async () => {
      hostStarting.resolve();
      await allowReady.promise;
      return await startHost();
    };
    const pending = harness.startSpawn({}, {
      revalidateBeforeCommit: async () => retired ? refusal : null,
    }, 'stopped-session');
    try {
      await hostStarting.promise;
      retired = true;
      allowReady.resolve();
      expect(await pending).toEqual(refusal);
      expect(harness.hostedEnvironments).toEqual([]);
      expect(harness.tracked.size).toBe(0);
    } finally {
      allowReady.resolve();
      await pending;
      harness.releaseAll();
    }
  });

  it('keeps resources and exact tracking when a cancelled Add starts before Stop registration', { timeout: 120_000 }, async () => {
    const addReachedHost = Promise.withResolvers<void>();
    const admitAdd = Promise.withResolvers<void>();
    const runnerStarted = Promise.withResolvers<string>();
    const registerStop = Promise.withResolvers<void>();
    const stopReady = Promise.withResolvers<void>();
    const finishTarget = Promise.withResolvers<void>();
    const finishSibling = Promise.withResolvers<void>();
    let holdNextAdd = false;
    const harness = await createHarness(undefined, async () => {
      if (holdNextAdd) {
        holdNextAdd = false;
        addReachedHost.resolve();
        await admitAdd.promise;
      }
      return captureProcessBirthWitness(process.pid);
    }, async () => {
      const environment = sessionProcessEnvironment();
      if (!environment.HAPPIER_TEST_CANCEL_DURING_ADD) {
        await finishSibling.promise;
        return;
      }
      runnerStarted.resolve(environment[SESSION_TRACKING_KEY_ENV]!);
      await registerStop.promise;
      bindHostedSessionStop(async () => { finishTarget.resolve(); });
      stopReady.resolve();
      await finishTarget.promise;
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const resources = createProviderLaunchResourceScope();
    const retireUnstarted = vi.fn();
    const releaseOnExit = vi.fn();
    resources.register({ onFailure: retireUnstarted, onExit: releaseOnExit });
    const targetId = 'cancelled-in-add';
    const siblingId = 'surviving-in-add';
    const cancellation = new AbortController();
    try {
      const sibling = await harness.spawnSession(siblingId);
      expect(sibling.result).toMatchObject({ type: 'success', sessionId: siblingId });
      const host = harness.hosts[0]!;
      holdNextAdd = true;
      const pending = harness.startSpawn({ HAPPIER_TEST_CANCEL_DURING_ADD: '1' }, {}, targetId, resources, cancellation.signal);
      await addReachedHost.promise;
      cancellation.abort();
      admitAdd.resolve();

      const trackingKey = await runnerStarted.promise;
      expect(host.host.watchSession(trackingKey)).not.toBeNull();
      expect(retireUnstarted).not.toHaveBeenCalled();
      expect(releaseOnExit).not.toHaveBeenCalled();
      const tracked = await vi.waitFor(() => {
        const record = [...harness.tracked.values()].find(session => session.trackingKey === trackingKey);
        expect(record?.happySessionId).toBe(targetId);
        return record!;
      });
      await tracked.acceptedSpawnMarkerGate;
      expect(await readSessionMarker(tracked.trackingKey)).toMatchObject({ happySessionId: targetId, pid: sibling.record.pid });
      expect(host.host.watchSession(sibling.record.trackingKey)).not.toBeNull();

      // The cancellation reached the host before the runner could take it; no second Stop is needed.
      registerStop.resolve();
      await stopReady.promise;
      await expect(pending).resolves.toMatchObject({ type: 'error' });
      expect(harness.tracked.has(tracked.trackingKey)).toBe(false);
      expect(harness.exits.map(({ exit }) => exit.trackingKey)).toEqual([tracked.trackingKey]);
      expect(retireUnstarted).not.toHaveBeenCalled();
      expect(releaseOnExit).toHaveBeenCalledOnce();
      expect(harness.tracked.get(sibling.record.trackingKey)).toBe(sibling.record);
      expect(host.host.watchSession(sibling.record.trackingKey)).not.toBeNull();
      expect(host.exit).not.toHaveBeenCalled();
    } finally {
      cancellation.abort();
      admitAdd.resolve();
      registerStop.resolve();
      finishTarget.resolve();
      finishSibling.resolve();
    }
  });

  it('admits a cold Spawn without preloading the runner from its prestart hold', async () => {
    const harness = await createHarness();
    const preloadsBefore = census.runnerPreloads;
    const demand = new AbortController();
    const held = harness.sessionHost.prestart(demand.signal, { preloadRunner: false });
    try {
      await vi.waitFor(async () => {
        expect(hostSockets.size).toBeGreaterThan(0);
        expect(await harness.sessionHost.readIdleHost(demand.signal)).toBeUndefined();
      });
      const added = await harness.sessionHost.addSession({
        trackingKey: 'cold-spawn', argv: ['codex'], env: {}, cwd: testHome,
      });
      expect(added.status).toBe('added');
      demand.abort();
      await held;
      expect(census.runnerPreloads - preloadsBefore).toBe(0);
    } finally {
      demand.abort();
      await held;
      harness.releaseAll();
    }
  }, 60_000);

  it('does not start an intent preload while Add admission is pending', async () => {
    const preloadsBefore = census.runnerPreloads;
    const addReachedHost = Promise.withResolvers<void>();
    const finishAdd = Promise.withResolvers<void>();
    let checkingAdd = false;
    const harness = await createHarness(undefined, async () => {
      if (!checkingAdd) {
        checkingAdd = true;
        addReachedHost.resolve();
        await finishAdd.promise;
      }
      return captureProcessBirthWitness(process.pid);
    });
    const added = harness.sessionHost.addSession({
      trackingKey: 'add-before-intent', argv: ['codex'], env: {}, cwd: testHome,
    });
    await addReachedHost.promise;
    const intent = holdLocalSessionHost({ hostPid: process.pid });
    try {
      expect(await intent.held).toBe(true);
      expect(census.runnerPreloads - preloadsBefore).toBe(0);
      finishAdd.resolve();
      expect((await added).status).toBe('added');
    } finally {
      intent.release();
      finishAdd.resolve();
      await added;
      harness.releaseAll();
    }
  }, 60_000);

  it('settles an idle Session during stale host handover and still recovers an undelivered Run result', { timeout: 120_000 }, async () => {
    const { retainExecutionRunWorkerUpdate } = await import('../executionRunRegistry');
    const first = await createHarness();
    const idle = await first.spawnSession('handover-idle');
    const delivery = await first.spawnSession('handover-delivery');
    await retainExecutionRunWorkerUpdate({
      sessionId: 'handover-delivery', localId: 'execution-run-worker-update:handover-delivery', wakeParent: true, update: {
        v: 1, workerKind: 'execution_run', workerId: 'run_handover_delivery', ownerState: 'succeeded',
        wake: 'finished', headline: 'Run finished', result: 'Finished Run result', canInspect: true,
      },
    });
    for (const socket of hostSockets) socket.destroy();
    const restarted = await createHarness();
    const reattached = [idle.record, delivery.record].map((record): TrackedSession => ({
      trackingKey: record.trackingKey, pid: record.pid, happySessionId: record.happySessionId,
      startedBy: 'daemon', processStartTimeMs: 1_000, processCommand: HOST_COMMAND,
      reattachedFromDiskMarker: true, spawnOptions: { directory: testHome },
    }));
    for (const session of reattached) restarted.tracked.set(session.trackingKey, session);
    const resumed: Array<string | undefined> = [];
    restarted.setExitObserver(createOnChildExited({
      trackedSessionsByKey: restarted.tracked, spawnResourceCleanupByKey: restarted.spawnResourceCleanupByKey,
      sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: readInactiveExitMachine,
      onUnexpectedExit: session => { resumed.push(session.happySessionId); },
    }));

    expect(restarted.adoptReattached(reattached, () => false)).toBe(2);
    const handles = reattached.map(session => session.hostedSession!);
    await vi.waitFor(() => expect(first.hosts.at(-1)!.exit).toHaveBeenCalledWith(SESSION_HOST_HANDOVER_EXIT_CODE), { timeout: 20_000 });
    for (const handle of handles) handle.reportHostMissing();
    await Promise.all(handles.map(handle => handle.observed));
    expect(restarted.exits.map(({ exit }) => exit.reason)).toEqual(['process-exited', 'process-exited']);
    expect(resumed).toEqual(['handover-delivery']);
  });

  it.each([
    { scenario: 'admits Add when its prestart hold closes during admission', resetTransport: false },
    { scenario: 'preserves a transport reset during Add as a typed failure', resetTransport: true },
  ])('$scenario', { timeout: 120_000 }, async ({ resetTransport }) => {
    const preloadsBefore = census.runnerPreloads;
    let beginAdd!: () => void;
    const addReachedHost = new Promise<void>(resolve => { beginAdd = resolve; });
    let finishAdd!: () => void;
    const peerRead = new Promise<void>(resolve => { finishAdd = resolve; });
    let holdAdmitted = false;
    let addRequests = 0;
    const harness = await createHarness(undefined, async () => {
      if (holdAdmitted) {
        addRequests += 1;
        beginAdd();
        await peerRead;
      }
      return captureProcessBirthWitness(process.pid);
    });
    const intent = new AbortController();
    const held = harness.sessionHost.prestart(intent.signal);
    try {
      await vi.waitFor(() => expect(census.runnerPreloads).toBe(preloadsBefore + 1));
      holdAdmitted = true;
      const [holdSocket] = hostSockets;
      const trackingKey = 'session-during-prestart-release';
      const admission = harness.sessionHost.addSession({ trackingKey,
        argv: ['codex'], env: {}, cwd: testHome });
      await addReachedHost;
      if (resetTransport) {
        for (const socket of hostSockets) if (socket !== holdSocket) socket.destroy();
      } else {
        const holdClosed = once(holdSocket!, 'close');
        intent.abort();
        await holdClosed;
        finishAdd();
      }
      const added = await admission;
      if (resetTransport) {
        expect(added).toMatchObject({ status: 'failed' });
        if (added.status !== 'failed' || added.result.type !== 'error') throw new Error('Expected admission reset');
        expect(projectSessionSpawnFailure(added.result)).toMatchObject({ type: 'error', code: 'spawn_failed',
          launchError: { code: 'ECONNRESET', failureCause: { phase: 'client_start',
            carrierFailure: { closingSide: 'peer_or_transport', closingStage: 'local_http_head' },
            actionCause: { phase: 'session_host.admission', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null },
          } },
        });
        expect(harness.hostedEnvironments).toEqual([]);
      } else {
        expect(added).toMatchObject({ status: 'added' });
        if (added.status !== 'added') throw new Error('Expected Session admission');
        expect(harness.hosts).toHaveLength(1);
        expect(addRequests).toBe(1);
        expect(harness.hosts[0]!.host.watchSession(trackingKey)).not.toBeNull();
        expect(harness.hostedEnvironments).toHaveLength(1);
        harness.releaseAll();
        await expect(added.session.ended).resolves.toMatchObject({ exitCode: 0, hostLost: false });
        expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();
      }
    } finally {
      intent.abort();
      finishAdd();
      await held;
      harness.releaseAll();
      for (const { process, host } of harness.hosts) {
        process.emit('SIGTERM');
        await host.whenEnded;
      }
    }
  });
  it('starts on a fresh host when the adopted host cannot decode the launch record, leaving its Session running', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const oldPid = 2_000_002;
    const directory = await mkdtemp(join(resolveOwnerOnlySocketRoot('old-XXXXXX/rpc'), 'old-'));
    const endpoint = createOwnerOnlyLocalEndpoint({ endpointPath: join(directory, 'rpc'), windowsPipePrefix: 'happier-session-rpc-' });
    const descriptorDirectory = join(configuration.activeServerDir, 'session-rpc');
    const descriptor = join(descriptorDirectory, `session-host-${oldPid}.json`);
    const oldSessionKey = mintSessionTrackingKey();
    const oldAdd = Promise.withResolvers<ServerResponse>();
    const oldWatch = Promise.withResolvers<ServerResponse>();
    const refusals: string[] = [];
    const unexpectedPaths: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      request.setEncoding('utf8');
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.once('end', () => {
        const { trackingKey, launch } = JSON.parse(body) as { trackingKey: string; launch?: { requesterSettings?: unknown } };
        if (request.url === '/v1/session-host/add') {
          // The older host's strict launch decoder predates requesterSettings.
          if (launch?.requesterSettings !== undefined) {
            refusals.push(trackingKey);
            response.writeHead(400, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ errorCode: 'RPC_FORBIDDEN', error: 'private host response' }));
            return;
          }
          if (trackingKey === oldSessionKey) oldAdd.resolve(response);
        } else if (request.url === '/v1/session-host/watch' && trackingKey === oldSessionKey) {
          oldWatch.resolve(response);
        } else {
          unexpectedPaths.push(request.url);
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.flushHeaders();
      });
    });
    const kill = process.kill.bind(process);
    const signalProcess = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid !== oldPid) return kill(pid, signal);
      if (signal === 0) return true;
      throw new Error('Unexpected signal to the adopted host');
    });
    const log = vi.spyOn(logger, 'infoFile');
    try {
      await endpoint.listen(server);
      await endpoint.secure();
      await mkdir(descriptorDirectory, { recursive: true, mode: 0o700 });
      await writeFile(descriptor, JSON.stringify({
        v: 1, kind: 'session_host', pid: oldPid, endpoint: { kind: endpoint.kind, path: endpoint.endpointPath },
      }), { mode: 0o600 });
      const oldSession = addLocalSessionHostSession({
        hostPid: oldPid, request: { trackingKey: oldSessionKey, argv: ['codex'], cwd: testHome, env: {} },
      });
      await expect(oldSession.admitted).resolves.toBe(true);
      const reattached = {
        trackingKey: oldSessionKey, pid: oldPid, happySessionId: oldSessionKey, processStartTimeMs: 1_000,
        processCommand: HOST_COMMAND, startedBy: 'daemon', reattachedFromDiskMarker: true,
      } as TrackedSession;
      harness.tracked.set(oldSessionKey, reattached);
      expect(harness.adoptReattached([reattached])).toBe(1);
      const watching = await oldWatch.promise;
      expect(harness.sessionHost.isCurrentHostProcess?.(oldPid)).toBe(true);
      const launchesBefore = census.hostLaunches;
      const requesterSettings = {
        accountId: 'launch-requester', serverId: 'launch-home', sessionId: 'settings-session',
        versionFloor: 7, admitted: { version: 7, loadedAtMs: 42, values: {
          backendEnabledByTargetKey: { 'agent:happier.agent.claude/claude': true },
          sessionPendingQueueDeliveryTiming: 'after_runtime_idle' as const,
        } },
      };
      let settled: SpawnSessionResult | undefined;
      const started = harness.startSpawn({}, { sessionHostRequesterSettings: requesterSettings }).then(result => settled = result);
      const admitted = await vi.waitFor(() => {
        if (settled) return settled;
        const tracked = [...harness.tracked.values()].find(record => record !== reattached);
        if (!tracked) throw new Error('New Session admission pending');
        return tracked;
      }, { timeout: 60_000 });
      expect(refusals).toHaveLength(1);
      if ('type' in admitted) expect(admitted).toMatchObject({ type: 'success' });
      else {
        await admitted.acceptedSpawnMarkerGate;
        await harness.report('new-session', createTestMetadata({
          hostPid: admitted.pid, happyHomeDir: configuration.happyHomeDir, path: testHome, startedBy: 'daemon',
        }), undefined, undefined, admitted.trackingKey);
        expect(admitted.happySessionId).toBe('new-session');
        expect(refusals).toEqual([admitted.trackingKey]);
      }
      await expect(started).resolves.toMatchObject({ type: 'success', sessionId: 'new-session' });
      expect(census.hostLaunches - launchesBefore).toBe(1);
      expect(harness.hostedLaunches).toEqual([{ requesterSettings }]);
      expect(harness.sessionHost.isCurrentHostProcess?.(oldPid)).toBe(false);
      expect(harness.exits).toEqual([]);
      expect(unexpectedPaths).toEqual([]);
      expect(signalProcess.mock.calls.filter(([pid, signal]) => pid === oldPid && signal !== 0)).toEqual([]);
      expect(log.mock.calls).toContainEqual([expect.any(String), {
        hostPid: oldPid, trackingKey: refusals[0], httpStatus: 400, errorCode: 'RPC_FORBIDDEN',
      }]);
      const end = JSON.stringify({ exitCode: 0 });
      (await oldAdd.promise).end(end);
      watching.end(end);
      await expect(oldSession.ended).resolves.toMatchObject({ exitCode: 0 });
      await reattached.hostedSession!.observed;
      expect(harness.exits).toContainEqual({ pid: oldPid,
        exit: expect.objectContaining({ trackingKey: oldSessionKey, reason: 'process-exited', code: 0 }) });
    } finally {
      harness.releaseAll();
      log.mockRestore();
      server.closeAllConnections();
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      await endpoint.remove();
      await rm(descriptor, { force: true });
      await rm(directory, { recursive: true, force: true });
      signalProcess.mockRestore();
    }
  });
  it('retains a host admission refusal in the public spawn failure without starting a Session', { timeout: 120_000 }, async () => {
    const harness = await createHarness(undefined, async () => null);
    const record = vi.spyOn(logger, 'infoFile');
    try {
      const result = await harness.startSpawn();
      if (result.type !== 'error') throw new Error('Expected admission refusal');
      expect(projectSessionSpawnFailure(result))
        .toMatchObject({ type: 'error', launchError: { code: 'local_session_peer_refused',
          failureCause: { phase: 'client_start', httpStatus: 403 } } });
      expect(record.mock.calls.filter(([, fields]) => (fields as { phase?: string })?.phase === 'runner_process_start'))
        .toEqual([[expect.any(String), expect.objectContaining({ status: 'refused', launchMode: 'cold_host', errorCode: 'local_session_peer_refused',
          trackingKey: expect.stringMatching(/^session-/) })]]);
    } finally {
      record.mockRestore();
    }
    expect(harness.hostedEnvironments).toEqual([]);
  });
  it('preserves a hosted runner startup cause through the public spawn failure', { timeout: 120_000 }, async () => {
    const failureCause = { code: 'RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING',
      phase: 'client_start' as const, failureReason: 'unknown' as const };
    const harness = await createHarness(Object.assign(new Error('PRIVATE_BODY'), { failureCause }));
    const { result } = await harness.spawnSession('failed-session');
    if (result.type !== 'error') throw new Error('Expected startup failure');
    const projected = projectSessionSpawnFailure({ errorCode: result.errorCode,
      errorMessage: result.errorMessage, errorDetail: result.errorDetail });
    expect(projected).toMatchObject({ type: 'error', code: 'spawn_failed', launchError: { failureCause } });
    expect(JSON.stringify(projected)).not.toContain('PRIVATE_BODY');
  });
  it('ends a Session admitted for another Account with its typed account_changed cause in the public spawn failure', { timeout: 120_000 }, async () => {
    const harness = await createHarness(new SessionHostLaunchAccountChangedError());
    const { result } = await harness.spawnSession('account-changed');
    if (result.type !== 'error') throw new Error('Expected startup refusal');
    expect(projectSessionSpawnFailure({ errorCode: result.errorCode, errorMessage: result.errorMessage, errorDetail: result.errorDetail }))
      .toMatchObject({ type: 'error', launchError: { failureCause: { phase: 'authentication', failureReason: 'account_changed' } } });
  });
  it('sends the admitted launch record (Account, epoch, Machine, Settings floor, runner bootstrap) with the host add', { timeout: 120_000 }, async () => {
    const definition = PluginAgentContributionV2Schema.parse(codexManifest.contributes.agents?.[0]);
    const issued = await createRunnerAgentSessionBootstrapAuthorization({
      happyHomeDir: configuration.happyHomeDir, publicReleaseRing: configuration.publicReleaseRing,
      descriptor: { v: 1, pluginId: codexManifest.id, pluginVersion: codexManifest.version, agentId: definition.id,
        backendId: 'codex', occurrenceId: 'recorded-admitted-runtime',
        sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'pinned_runner_snapshot', snapshotId: 'recorded' } },
        agentDeclaration: { provenance: 'first_party', source: { kind: 'bundled' }, definition } },
    });
    const account = { accountId: 'account-a', credentialEpoch: 1, machineId: 'machine-1', settingsVersion: 7 };
    const harness = await createHarness();
    // The record reaches the host at add time. The later report runs the recorded descriptor's own
    // adoption checks, which this fixture does not satisfy; only the add is asserted here.
    const launched = harness.spawnSession('launch-record', {}, {
      sessionHostLaunchAccount: account, runnerAgentSessionBootstrapAuthorization: issued.authorization }).catch(() => null);
    await vi.waitFor(() => expect(harness.hostedLaunches).toHaveLength(1), { timeout: 60_000 });
    expect(harness.hostedLaunches[0]).toEqual({ account,
      runnerBootstrap: { path: issued.authorization.bootstrapFilePath, bootstrap: issued.authorization.bootstrap } });
    // Facts only (exact shape above): no bearer or Settings read key crosses the host channel.
    await launched;
    harness.releaseAll();
    await issued.cleanupBootstrapFile();
  });
  it('delivers the exact requester Settings version and values in the authenticated launch record', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const requesterSettings = {
      accountId: 'launch-requester', serverId: 'launch-home', sessionId: 'settings-session',
      versionFloor: 7, admitted: { version: 7, loadedAtMs: 42, values: {
        backendEnabledByTargetKey: { 'agent:happier.agent.claude/claude': true },
        sessionPendingQueueDeliveryTiming: 'after_runtime_idle' as const,
        notificationsSettingsV1: { readyIncludeMessageText: false },
      } },
    };
    const added = await harness.sessionHost.addSession({
      trackingKey: 'settings-session', argv: ['claude', '--started-by', 'daemon'], env: {}, cwd: testHome,
      launch: { requesterSettings },
    });
    expect(added.status).toBe('added');
    await vi.waitFor(() => expect(harness.hostedLaunches).toEqual([{ requesterSettings }]));
    expect(harness.hostedEnvironments[0]).not.toHaveProperty('requesterSettings');
    harness.releaseAll();
  });
  it('launches the host with the daemon\'s Home and server identity, even when the daemon environment lacks them', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const launchesBefore = census.hostLaunchEnvironments.length;
    const a = await harness.spawnSession('session-a');
    expect(a.result).toMatchObject({ type: 'success', sessionId: 'session-a' });
    const launched = census.hostLaunchEnvironments.slice(launchesBefore);
    expect(launched).toHaveLength(1);
    expect(launched[0]).toMatchObject({
      HAPPIER_HOME_DIR: configuration.happyHomeDir,
      HAPPIER_ACTIVE_SERVER_ID: configuration.activeServerId,
    });
    // The host is tracked by its own pid (from its ready line), never the launch supervisor's.
    expect(a.record.pid).toBe(process.pid);
    harness.releaseAll();
    await a.record.hostedSession!.observed;
  });
});

describe('session host placement decision', () => {
  it.each(['linux', 'darwin', 'win32'])('uses one shared host for headless Sessions on %s', (platform) => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: platform });
    try {
      const placement = createSessionHostPlacement({ processEnv: {}, logDebug: () => {} });
      const host = placement.place();
      expect(host).toBeDefined();
      expect(placement.place()).toBe(host);
    } finally {
      Object.defineProperty(process, 'platform', originalPlatform);
    }
  });
});

describe.skipIf(process.platform === 'win32')('a warm host for a command typed in a terminal', () => {
  /** The typed command's side: it offers its command line to whoever connects. */
  const offerCommand = async (env: Record<string, string>) => {
    const { createServer: createSocketServer } = await import('node:net');
    const { sendFrame } = await import('@/terminal/lent/frames');
    const directory = await mkdtemp(join(testHome, 'offer-'));
    const path = join(directory, 's');
    const server = createSocketServer(socket => {
      socket.on('error', () => undefined);
      sendFrame(socket, { type: 'command', command: { args: ['claude'], cwd: directory, umask: 0o022, tty: '/dev/null',
        exitCodeFile: join(directory, 'exit'), env } });
    });
    await new Promise<void>(resolve => server.listen(path, resolve));
    return { path, close: () => server.close() };
  };
  const shell = (extra: Record<string, string> = {}) => ({ HOME: process.env.HOME!, HAPPIER_HOME_DIR: testHome, ...extra });

  it('gives an App Session that arrives with the typed command a process of its own', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const offer = await offerCommand(shell());
    try {
      await harness.sessionHost.setIdleWarmth(true, () => harness.hosts.length === 0);
      const warm = harness.hosts[0]!;
      const startHost = census.startHost!;
      // Both "processes" of this test are one, with one endpoint: the second takes it once the first has left.
      census.startHost = async () => { await warm.host.whenLent; liveInProcessHosts.delete(warm); return await startHost(); };
      const [lent, app] = await Promise.all([harness.sessionHost.lendIdleHost(offer.path), harness.spawnSession('app-session')]);
      expect(lent).toBe(true);
      expect((await warm.host.whenLent).command.args).toEqual(['claude']);
      expect(app.result).toMatchObject({ type: 'success' });
      expect(harness.hosts).toHaveLength(2);
      expect(warm.host.watchSession(app.record.trackingKey)).toBeNull();
      expect(harness.hosts[1]!.host.watchSession(app.record.trackingKey)).not.toBeNull();
      // Hosting again, this process would put an App Session into the person's terminal.
      expect(await harness.sessionHost.lendIdleHost(offer.path)).toBe(false);
    } finally {
      offer.close();
      harness.releaseAll();
      // A daemon that still wants a warm host would start one into the next test.
      await harness.sessionHost.setIdleWarmth(false);
    }
  });

  it('moves an App Session that had this process already, but was not in it yet, to a process of its own', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const offer = await offerCommand(shell());
    try {
      await harness.sessionHost.setIdleWarmth(true, () => harness.hosts.length === 0);
      const warm = harness.hosts[0]!;
      const startHost = census.startHost!;
      census.startHost = async () => { await warm.host.whenLent; liveInProcessHosts.delete(warm); return await startHost(); };
      let lent: Promise<boolean> | undefined;
      const trackingKey = mintSessionTrackingKey();
      const added = await harness.sessionHost.addSession({ trackingKey, argv: ['codex'], env: {}, cwd: testHome }, {
        scope: { accountId: 'account', serverId: 'server', credentialEpoch: 0 },
        // The Session has its host and now waits for the host's answer about the Account.
        subscribe: () => { lent ??= harness.sessionHost.lendIdleHost(offer.path); return () => undefined; },
      });
      expect(await lent).toBe(true);
      expect(added.status).toBe('added');
      expect(harness.hosts).toHaveLength(2);
      expect(warm.host.watchSession(trackingKey)).toBeNull();
      expect(harness.hosts[1]!.host.watchSession(trackingKey)).not.toBeNull();
    } finally {
      offer.close();
      harness.releaseAll();
      // A daemon that still wants a warm host would start one into the next test.
      await harness.sessionHost.setIdleWarmth(false);
    }
  });

  it('has the next warm process ready for a terminal once the Agent of this one runs', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const offer = await offerCommand(shell());
    try {
      await harness.sessionHost.setIdleWarmth(true);
      const warm = harness.hosts[0]!;
      const { runtimePreloads, typedCommandPreloads } = census;
      expect(await harness.sessionHost.lendIdleHost(offer.path)).toBe(true);
      await warm.host.whenLent;
      liveInProcessHosts.delete(warm);
      expect(harness.hosts).toHaveLength(1);
      harness.sessionHost.warmAfterLoan();
      await vi.waitFor(() => expect(census.typedCommandPreloads).toBe(typedCommandPreloads + 1), { timeout: 30_000 });
      expect(census.runtimePreloads).toBe(runtimePreloads + 1);
      expect(harness.hosts).toHaveLength(2);
    } finally {
      offer.close();
      harness.releaseAll();
      // A daemon that still wants a warm host would start one into the next test.
      await harness.sessionHost.setIdleWarmth(false);
    }
  });

  it('remembers a lent terminal start across daemon restart and makes no second marker write', { timeout: 120_000 }, async () => {
    const original = await createHarness();
    const firstOffer = await offerCommand(shell());
    try {
      await original.sessionHost.setIdleWarmth(true);
      const warm = original.hosts[0]!;
      expect(await original.sessionHost.lendIdleHost(firstOffer.path)).toBe(true);
      await warm.host.whenLent;
      liveInProcessHosts.delete(warm);
      await vi.waitFor(() => expect(markerWrites()).toHaveLength(1));
      await expect(markerWrites()[0]).resolves.toBeUndefined();
      await expect(readFile(terminalStartMarker(), 'utf8')).resolves.toBe('');
    } finally {
      firstOffer.close();
      await original.sessionHost.setIdleWarmth(false);
    }

    const { runnerPreloads, runtimePreloads, typedCommandPreloads } = census;
    const restarted = await createHarness();
    const secondOffer = await offerCommand(shell());
    try {
      await restarted.sessionHost.setIdleWarmth(true);
      await vi.waitFor(() => expect(census.typedCommandPreloads - typedCommandPreloads).toBe(1));
      expect(census.runtimePreloads - runtimePreloads).toBe(1);
      expect(census.runnerPreloads - runnerPreloads).toBe(1);
      expect(await restarted.sessionHost.lendIdleHost(secondOffer.path)).toBe(true);
      await restarted.hosts[0]!.host.whenLent;
      liveInProcessHosts.delete(restarted.hosts[0]!);
      expect(markerWrites()).toHaveLength(1);
    } finally {
      secondOffer.close();
      await restarted.sessionHost.setIdleWarmth(false);
    }
  });

  it('starts the next warm process for a terminal only after the typed start beside it has ended', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const started = Promise.withResolvers<void>();
    try {
      const { typedCommandPreloads } = census;
      harness.sessionHost.followTypedStart(started.promise);
      await harness.sessionHost.setIdleWarmth(true);
      expect(harness.hosts).toHaveLength(0);
      started.resolve();
      await vi.waitFor(() => expect(census.typedCommandPreloads).toBe(typedCommandPreloads + 1), { timeout: 30_000 });
      expect(harness.hosts).toHaveLength(1);
    } finally {
      started.resolve();
      harness.releaseAll();
      // A daemon that still wants a warm host would start one into the next test.
      await harness.sessionHost.setIdleWarmth(false);
    }
  });

  it('declines the terminal loan while a typed-command import is failing', async () => {
    await mkdir(dirname(terminalStartMarker()), { recursive: true });
    await writeFile(terminalStartMarker(), '');
    const importing = Promise.withResolvers<void>();
    const typedImport = Promise.withResolvers<void>();
    const harness = await createHarness(undefined, undefined, undefined, undefined, undefined, undefined, {
      typedCommand: () => {
        importing.resolve();
        return typedImport.promise;
      },
    });
    const offer = await offerCommand(shell({}));
    try {
      await harness.sessionHost.setIdleWarmth(true);
      await importing.promise;
      const lending = harness.sessionHost.lendIdleHost(offer.path);
      typedImport.reject(new SyntaxError('A typed-command module did not link'));
      await expect(lending).resolves.toBe(false);
      await harness.hosts[0]!.host.whenEnded;
      expect(harness.hosts[0]!.exit).toHaveBeenCalledExactlyOnceWith(0);
    } finally {
      typedImport.resolve();
      offer.close();
      await harness.sessionHost.setIdleWarmth(false);
    }
  });

  it('keeps hosting when the typed shell sets something this process read differently', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const offer = await offerCommand(shell({ HAPPIER_ONLY_IN_THIS_SHELL: '1' }));
    try {
      await harness.sessionHost.setIdleWarmth(true);
      expect(await harness.sessionHost.lendIdleHost(offer.path)).toBe(false);
      const { result, record } = await harness.spawnSession('after-refusal');
      expect(result).toMatchObject({ type: 'success' });
      expect(harness.hosts).toHaveLength(1);
      expect(harness.hosts[0]!.host.watchSession(record.trackingKey)).not.toBeNull();
    } finally {
      offer.close();
      harness.releaseAll();
      // A daemon that still wants a warm host would start one into the next test.
      await harness.sessionHost.setIdleWarmth(false);
    }
  });

  it('leaves an open terminal Session alone when a restarted daemon looks for its host', async () => {
    const harness = await createHarness();
    const typed = { trackingKey: mintSessionTrackingKey(), pid: process.pid, startedBy: 'terminal', reattachedFromDiskMarker: true,
      processCommand: HOST_COMMAND, happySessionId: 'typed-session' } as TrackedSession;
    expect(harness.adoptReattached([typed])).toBe(0);
    expect(typed.hostedSession).toBeUndefined();
    expect(harness.sessionHost.isRunning?.()).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('daemon session host placement', () => {
  it('drains a sent command failure before classifying a physical host exit', async () => {
    const finishCommand = Promise.withResolvers<void>();
    const failureCause = { code: 'RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING',
      phase: 'client_start', failureReason: 'unknown' } as const;
    const harness = await createHarness(undefined, undefined, async () => {
      await finishCommand.promise;
      endSessionCommand(reportSessionRunnerFailure(Object.assign(new Error('fixture command failed'), { failureCause })));
    });
    try {
      const existing = new Set(hostSockets);
      const added = await harness.sessionHost.addSession({ trackingKey: 'buffered-command-failure', argv: ['codex'], env: {}, cwd: testHome });
      if (added.status !== 'added') throw new Error('Expected Session admission');
      const sockets = [...hostSockets].filter(socket => !existing.has(socket));
      expect(sockets).toHaveLength(1);
      const socket = sockets[0]!;
      const bytesBeforeEnd = socket.bytesWritten;
      const child = census.hostChildren.at(-1)!;
      let commandDelivered = false;
      let deliveredBeforeHostExit: boolean | undefined;
      void added.session.ended.then(() => { commandDelivered = true; });
      // HTTP has flushed the response to the socket when its writable side
      // finishes. Node may report the child exit before the daemon reads it.
      socket.once('finish', () => {
        deliveredBeforeHostExit = commandDelivered;
        child.signalCode = 'SIGKILL';
        child.emit('exit', null, 'SIGKILL');
      });
      finishCommand.resolve();
      await vi.waitFor(() => expect(deliveredBeforeHostExit).toBe(false));
      expect(socket.bytesWritten).toBeGreaterThan(bytesBeforeEnd);
      await expect(added.session.ended).resolves.toMatchObject({ exitCode: 1, signal: null, hostLost: false, failureCause });
      expect(added.session.hasReportedCommandEnd()).toBe(true);
    } finally {
      finishCommand.resolve();
    }
  });

  it('keeps End with a busy live host after Stop stops waiting for its answer', async () => {
    const releaseAdmission = Promise.withResolvers<void>();
    const admissionPending = Promise.withResolvers<void>();
    const stop = new AbortController();
    let holdPeer = false;
    const harness = await createHarness(undefined, async () => {
      if (holdPeer) {
        admissionPending.resolve();
        await releaseAdmission.promise;
      }
      return captureProcessBirthWitness(process.pid);
    });
    try {
      const trackingKey = 'end-unresponsive-host';
      const added = await harness.sessionHost.addSession({ trackingKey, argv: ['codex'], env: {}, cwd: testHome });
      if (added.status !== 'added') throw new Error('Expected Session admission');

      holdPeer = true;
      let outcome: unknown;
      const ending = added.session.end(undefined, stop.signal).then(result => { outcome = result; });
      await admissionPending.promise;
      stop.abort();
      await vi.waitFor(() => expect(outcome).toEqual({ status: 'termination_requested' }));
      await ending;
      expect(harness.hosts[0]!.host.watchSession(trackingKey)).not.toBeNull();

      // No second End: the host takes the first one once it has time.
      holdPeer = false;
      releaseAdmission.resolve();
      await expect(added.session.ended).resolves.toMatchObject({ exitCode: 0, hostLost: false });
    } finally {
      releaseAdmission.resolve();
      harness.releaseAll();
    }
  });

  it('preserves a peer refusal for both End requests sharing one replacement Watch', async () => {
    const refuseWatch = Promise.withResolvers<void>();
    let peerAdmission: 'accept' | 'reject' | 'hold_first' = 'accept';
    let watchPending = false;
    const harness = await createHarness(undefined, async () => {
      if (peerAdmission === 'reject') return null;
      if (peerAdmission === 'hold_first' && !watchPending) {
        watchPending = true;
        await refuseWatch.promise;
        return null;
      }
      return captureProcessBirthWitness(process.pid);
    });
    try {
      const existing = new Set(hostSockets);
      const trackingKey = 'end-awaits-observation';
      const added = await harness.sessionHost.addSession({ trackingKey, argv: ['codex'], env: {}, cwd: testHome });
      if (added.status !== 'added') throw new Error('Expected Session admission');
      const sockets = [...hostSockets].filter(socket => !existing.has(socket));
      expect(sockets).toHaveLength(1);
      peerAdmission = 'reject';
      sockets[0]!.destroy();
      await expect(added.session.waitForCommandEnd()).resolves.toBe(false);

      peerAdmission = 'hold_first';
      const first = added.session.end();
      await vi.waitFor(() => expect(watchPending).toBe(true));
      const second = added.session.end();
      refuseWatch.resolve();
      await expect(Promise.all([first, second])).resolves.toEqual([
        { status: 'peer_refused' }, { status: 'peer_refused' },
      ]);
      expect(harness.hosts[0]!.host.watchSession(trackingKey)).not.toBeNull();

      peerAdmission = 'accept';
      await expect(added.session.end()).resolves.toEqual({ status: 'termination_requested' });
      await expect(added.session.ended).resolves.toMatchObject({ exitCode: 0, hostLost: false });
    } finally {
      peerAdmission = 'accept';
      refuseWatch.resolve();
      harness.releaseAll();
    }
  });

  it.each([false, true])('observes only the interrupted Session when the host stays alive (ends during reattachment: %s)', async (endsDuringWatch) => {
    const resumeWatch = Promise.withResolvers<void>();
    let holdWatch = false;
    const harness = await createHarness(undefined, async () => {
      if (holdWatch) await resumeWatch.promise;
      return captureProcessBirthWitness(process.pid);
    });
    const add = (trackingKey: string) => harness.sessionHost.addSession({ trackingKey, argv: ['codex'], env: {}, cwd: testHome });
    const existing = new Set(hostSockets);
    const first = await add('interrupted');
    if (first.status !== 'added') throw new Error('Expected first Session admission');
    const original = [...hostSockets].filter(s => !existing.has(s));
    const sibling = await add('uninterrupted');
    if (sibling.status !== 'added') throw new Error('Expected sibling admission');
    const host = harness.hosts[0]!;
    try {
      expect(original).toHaveLength(1);
      const [socket] = original;
      // Interrupt only the admitted Add response. The host still owns both commands.
      holdWatch = endsDuringWatch;
      socket!.destroy();
      if (endsDuringWatch) {
        const ended = host.host.watchSession('interrupted');
        harness.releaseSessions[0]!();
        await expect(ended).resolves.toMatchObject({ exitCode: 0 });
        resumeWatch.resolve();
      } else {
        const beforeWatch = new Set(hostSockets);
        await vi.waitFor(() => expect([...hostSockets].some(s => !beforeWatch.has(s) && s.bytesWritten > 0)).toBe(true));
        await expect(first.session.end()).resolves.toEqual({ status: 'termination_requested' });
      }
      const ends: unknown[] = [];
      void first.session.ended.then(end => ends.push(end));
      await vi.waitFor(() => expect(ends).toEqual([
        { exitCode: endsDuringWatch ? null : 0, signal: null, hostLost: false },
      ]));
      expect(first.session.hasReportedCommandEnd()).toBe(true);
      expect(harness.hostedEnvironments).toHaveLength(2);
      expect(host.host.watchSession('uninterrupted')).not.toBeNull();
      expect(host.exit).not.toHaveBeenCalled();
    } finally {
      resumeWatch.resolve();
      harness.releaseAll();
    }
    await expect(sibling.session.ended).resolves.toMatchObject({ exitCode: 0, hostLost: false });
  });

  it.each([false, true])('retains a live Session on refused Watch and observes its next Stop (adopted: %s)', { timeout: 120_000 }, async adopted => {
    let refusals = 0;
    let refuse = false;
    const owner = await createHarness(undefined, async () => {
      if (!refuse) return captureProcessBirthWitness(process.pid);
      refusals++;
      return null;
    });
    const before = new Set(hostSockets);
    const { record } = await owner.spawnSession('interrupted-command');
    const original = [...hostSockets].filter(socket => !before.has(socket) && !socket.destroyed);
    const sibling = await owner.spawnSession('other-command');
    const daemon = adopted ? await createHarness() : owner;
    const target: TrackedSession = adopted ? {
      trackingKey: record.trackingKey, pid: record.pid, happySessionId: record.happySessionId,
      processCommand: HOST_COMMAND, startedBy: 'daemon', processStartTimeMs: 1_000,
      reattachedFromDiskMarker: true, spawnOptions: { directory: testHome },
    } : record;
    const host = owner.hosts[0]!;
    try {
      let interrupted = original;
      if (adopted) {
        const existing = new Set(hostSockets);
        daemon.tracked.set(target.trackingKey, target);
        expect(daemon.adoptReattached([target])).toBe(1);
        interrupted = await vi.waitFor(() => {
          const sockets = [...hostSockets].filter(socket => !existing.has(socket) && socket.bytesWritten > 0);
          expect(sockets).toHaveLength(1);
          return sockets;
        });
      }
      daemon.setExitObserver(observeHostedStartupExit(daemon));
      const stop = createStopSession({
        trackedSessionsByKey: daemon.tracked, retireUpstreamAuthorityBeforeProcessStop: async () => true,
        waitForTrackedRunnersExit: async () => { throw new Error('Cannot wait for the shared host'); },
      });
      expect(interrupted).toHaveLength(1);
      refuse = true;
      interrupted[0]!.destroy();
      await vi.waitFor(() => expect(refusals).toBe(1));
      await expect(stop(target.happySessionId!)).resolves.toMatchObject({ status: 'incomplete' });
      expect(daemon.exits).toHaveLength(0);
      expect(daemon.tracked.get(target.trackingKey)).toBe(target);
      expect(daemon.sessionHost.isRunning?.()).toBe(true);
      expect(host.host.watchSession(target.trackingKey)).not.toBeNull();
      refuse = false;
      await expect(stop(target.happySessionId!)).resolves.toEqual({ status: 'stopped' });
      expect(target.hostedSession!.hasReportedCommandEnd()).toBe(true);
      expect(daemon.exits.map(({ exit }) => exit.trackingKey)).toEqual([target.trackingKey]);
      expect(owner.hostedEnvironments).toHaveLength(2);
      expect(host.host.watchSession(sibling.record.trackingKey)).not.toBeNull();
      expect(host.exit).not.toHaveBeenCalled();
    } finally {
      refuse = false;
      owner.releaseAll();
    }
  });

  it.each(['started', 'starting'] as const)('reports a %s Session as stopping until its busy host has ended it', { timeout: 120_000 }, async phase => {
    const releaseHost = Promise.withResolvers<void>();
    let busy = false;
    const harness = await createHarness(undefined, async () => {
      if (busy) await releaseHost.promise;
      return captureProcessBirthWitness(process.pid);
    }, phase === 'started' ? undefined : async () => {
      const ended = Promise.withResolvers<void>();
      bindHostedSessionStop(async () => { ended.resolve(); });
      await ended.promise;
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const sessionId = `stop-busy-host-${phase}`;
    let pending: Promise<unknown> | undefined;
    try {
      let record: TrackedSession;
      if (phase === 'started') ({ record } = await harness.spawnSession(sessionId));
      else ({ record, pending } = await startUnacknowledgedHostedSession(harness, sessionId));
      const stop = createStopSession({
        trackedSessionsByKey: harness.tracked,
        waitForTrackedRunnersExit: async () => { throw new Error('Cannot wait for the shared host'); },
      });
      busy = true;
      await expect(stop(sessionId)).resolves.toEqual({ status: 'requested' });
      expect(harness.tracked.get(record.trackingKey)).toBe(record);

      busy = false;
      releaseHost.resolve();
      await record.hostedSession!.observed;
      await vi.waitFor(() => expect(harness.tracked.has(record.trackingKey)).toBe(false));
    } finally {
      releaseHost.resolve();
      harness.releaseAll();
      await pending;
    }
  });

  it('returns an incomplete Stop if the command observer is unavailable after the host accepted End', { timeout: 120_000 }, async () => {
    const finish = Promise.withResolvers<void>();
    let accepted = false;
    let interrupted: import('node:net').Socket;
    const harness = await createHarness(undefined, async () => accepted ? null : captureProcessBirthWitness(process.pid), async () => {
      bindHostedSessionStop(async () => {
        accepted = true;
        interrupted.destroy();
      });
      await finish.promise;
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const existing = new Set(hostSockets);
    try {
      const { record } = await harness.spawnSession('stop-after-watch-loss');
      const sockets = [...hostSockets].filter(socket => !existing.has(socket) && !socket.destroyed);
      expect(sockets).toHaveLength(1);
      interrupted = sockets[0]!;
      const stop = createStopSession({
        trackedSessionsByKey: harness.tracked, retireUpstreamAuthorityBeforeProcessStop: async () => true,
        waitForTrackedRunnersExit: async () => { throw new Error('Cannot wait for the shared host'); },
      });
      let result: unknown;
      void stop(record.happySessionId!).then(outcome => { result = outcome; });
      await expect.poll(() => result, { timeout: 15_000 }).toEqual({ status: 'incomplete', reason: 'runner_exit_observer_unavailable' });
      expect(accepted).toBe(true);
      expect(harness.tracked.get(record.trackingKey)).toBe(record);
      expect(harness.hosts[0]!.host.watchSession(record.trackingKey)).not.toBeNull();
      finish.resolve();
      await crashLatestHost(harness);
      await record.hostedSession!.observed;
      expect(record.hostedSession!.hasReportedCommandEnd()).toBe(false);
    } finally {
      finish.resolve();
    }
  });

  it('starts no process for a second Session and ends only the Session whose host end it observed', { timeout: 120_000 }, async () => {
    const launchesBefore = census.hostLaunches;
    const harness = await createHarness();
    const a = await harness.spawnSession('session-a');
    const b = await harness.spawnSession('session-b');

    expect(a.result).toMatchObject({ type: 'success', sessionId: 'session-a' });
    expect(b.result).toMatchObject({ type: 'success', sessionId: 'session-b' });
    // Process census: one session host process, no runner process, for two Sessions.
    expect(census.hostLaunches - launchesBefore).toBe(1);
    expect(census.runnerLaunches).toBe(0);
    expect(a.record.pid).toBe(process.pid);
    expect(b.record.pid).toBe(process.pid);
    expect(a.record.childProcess).toBeUndefined();
    // Real spawn + report + marker reattachment retain the Session's mode, not the host argv.
    const marker = await readSessionMarker(a.record.trackingKey);
    const reattached = buildTrackedSessionFromMarker({ marker: marker!, startedByFallback: 'reattached',
      spawnOptions: { directory: testHome, existingSessionId: 'session-a' }, reattachedFromDiskMarker: true });
    expect(resolveSessionRunnerRestartEligibility(reattached)).toEqual({ eligible: true, disabledReason: null });

    // Stop of A goes through the host; its end is observed for A only, never as the host's exit.
    await expect(a.record.hostedSession!.end()).resolves.toEqual({ status: 'termination_requested' });
    await a.record.hostedSession!.observed;
    expect(harness.exits).toEqual([{ pid: process.pid, exit: expect.objectContaining({ trackingKey: a.record.trackingKey }) }]);
    expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();

    harness.releaseAll();
    await b.record.hostedSession!.observed;
    expect(harness.exits.map(({ exit }) => exit.trackingKey)).toEqual([a.record.trackingKey, b.record.trackingKey]);
  });

  it('ends a hosted Session on the first Stop when it reports process identity during the census', { timeout: 120_000 }, async () => {
    let processIdentityAvailable = false;
    const harness = await createHarness(undefined, undefined, undefined, {}, undefined, async pid =>
      processIdentityAvailable ? { pid, processStartTimeMs: 1_000, command: HOST_COMMAND } : null);
    harness.setExitObserver(observeHostedStartupExit(harness));
    const sessionId = 'ready-hosted-process-report';
    const { record, result } = await harness.spawnSession(sessionId);
    const sibling = await harness.spawnSession('ready-hosted-sibling');
    const daemonScopeKey = '123456789abc';
    const captureStarted = Promise.withResolvers<void>();
    const finishCapture = Promise.withResolvers<void>();
    const ownership = createProcessOwnershipRuntime({
      daemonScopeKey,
      platform: 'darwin',
      listRoots: snapshot => listHappierProcessRoots({ snapshot, trackedSessions: harness.tracked.values() }),
      censusDependencies: {
        platform: 'darwin',
        helperExecutablePath: '/fixture/process-census',
        async execFile() {
          captureStarted.resolve();
          await finishCapture.promise;
          return { stdout: JSON.stringify({ v: 1, capturedAtMs: Date.now(), logicalCpus: 1, partial: [],
            rows: [{ pid: process.pid, ppid: 1, pgid: process.pid, name: 'node',
              start: { startTimeMs: 1_000 }, principal: { kind: 'uid', value: '501' }, memory: null, cpuTimeUs: null }] }) };
        },
      },
    });
    const ownerRemainder = createEndOwnerRemainder({ processOwnershipRuntime: ownership, daemonScopeKey, firstPass() {} });
    const stop = createStopSession({
      trackedSessionsByKey: harness.tracked, ownerRemainder,
      waitForTrackedRunnersExit: async () => { throw new Error('Hosted Stop must use its Session end observer'); },
    });
    try {
      expect(result).toMatchObject({ type: 'success', sessionId });
      expect(sibling.result).toMatchObject({ type: 'success' });
      expect(record.runnerProcessIdentity).toBeUndefined();
      const stopping = stop(sessionId);
      await Promise.race([captureStarted.promise, stopping.then(outcome => {
        throw new Error(`Stop settled before the census: ${JSON.stringify(outcome)}`);
      })]);
      processIdentityAvailable = true;
      await harness.report(sessionId, { hostPid: record.pid, path: testHome, startedBy: 'daemon' } as Metadata,
        undefined, undefined, record.trackingKey);
      await record.reportMarkerCustody?.pending;
      expect(record.runnerProcessIdentity).toMatchObject({ pid: record.pid, processStartTimeMs: 1_000 });
      finishCapture.resolve();

      await expect(stopping).resolves.toEqual({ status: 'stopped' });
      expect(harness.tracked.has(record.trackingKey)).toBe(false);
      expect(harness.hosts[0]!.host.watchSession(sibling.record.trackingKey)).not.toBeNull();
    } finally {
      finishCapture.resolve();
      harness.releaseAll();
      await Promise.all([record.hostedSession!.observed, sibling.record.hostedSession!.observed]);
    }
  });

  it('settles Stop from the exact hosted end report after the endpoint retires', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const started = await harness.spawnSession('stop-during-hosted-exit');
    const { record } = started;
    const host = harness.hosts[0]!;
    let settleExit!: () => void;
    const settlement = new Promise<void>(resolve => { settleExit = resolve; });
    const observeExit = createOnChildExited({ trackedSessionsByKey: harness.tracked, spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: readInactiveExitMachine });
    harness.setExitObserver(async (pid, exit) => {
      await settlement;
      await observeExit(pid, exit);
    });
    try {
      harness.releaseAll();
      await vi.waitFor(() => expect(harness.exits).toEqual([
        { pid: record.pid, exit: expect.objectContaining({ trackingKey: record.trackingKey, code: 0 }) },
      ]));
      host.process.emit('SIGTERM');
      await host.host.whenEnded;
      await expect(endLocalSessionHostSession({ hostPid: record.pid, trackingKey: record.trackingKey }))
        .resolves.toEqual({ status: 'host_unavailable' });
      const stop = createStopSession({
        trackedSessionsByKey: harness.tracked,
        waitForTrackedRunnersExit: async () => { throw new Error('Hosted Stop must use its Session end observer'); },
        retireUpstreamAuthorityBeforeProcessStop: async () => {
          expect(harness.tracked.get(record.trackingKey)).toBe(record);
          return true;
        },
      });
      const stopping = stop(record.happySessionId!);
      // The daemon needs the exact command end plus the existing lifecycle settlement.
      await expect(Promise.race([stopping, new Promise(resolve => setTimeout(() => resolve('pending'), 100))]))
        .resolves.toBe('pending');
      settleExit();
      await expect(stopping).resolves.toEqual({ status: 'stopped' });
      expect(harness.tracked.has(record.trackingKey)).toBe(false);
    } finally {
      settleExit();
      harness.releaseAll();
      await record.hostedSession!.observed;
    }
  });

  it('ends a hosted Session preparing plugin MCP while computer Stop holds admission', { timeout: 120_000 }, async () => {
    const sessionId = 'stop-hosted-mcp-preparation';
    const controlToken = 'bulk-stop-control';
    const capability = 'A'.repeat(43);
    const prepare = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<{ status: number; body: unknown }>();
    const stopBound = Promise.withResolvers<void>();
    let address: string;
    const harness = await createHarness(undefined, undefined, async () => {
      bindHostedSessionStop(async () => { await prepared.promise; });
      stopBound.resolve();
      await prepare.promise;
      try {
        const result = await fetch(new URL(AGENT_RUNTIME_DAEMON_SERVICES_PATH, address), {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-happier-daemon-token': capability },
          body: JSON.stringify({ v: 1, context: { token: capability, sessionId },
            operation: { kind: 'mcp.plugin.prepare', preparationId: '4a6109ec-b317-450a-85ac-0ebcbd80b682',
              directory: testHome, catalog: { bindings: [] } } }),
        });
        prepared.resolve({ status: result.status, body: await result.json() });
      } catch (error) {
        prepared.reject(error);
      }
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const drain = createDaemonAdmissionDrain();
    const stop = createStopSession({
      trackedSessionsByKey: harness.tracked,
      waitForTrackedRunnersExit: async () => { throw new Error('Expected hosted End observation'); },
      ownerRemainder: {
        capture: async () => { prepare.resolve(); return undefined; },
        captureTree: async () => undefined,
        observeEnd: async () => ({ status: 'complete', outcomes: [] }),
        end: async () => ({ status: 'complete', outcomes: [] }),
      },
    });
    const dispatch = vi.fn(async () => ({ ok: false as const, error: {
      code: 'unexpected_mcp_dispatch', message: 'Preparation should be refused while stopping',
    } }));
    const app = createDaemonControlApp({ getChildren: () => [...harness.tracked.values()],
      machineId: 'bulk-stop-machine', admissionDrain: drain, controlToken,
      spawnSession: async () => { throw new Error('Unexpected spawn'); }, onHappySessionWebhook() {},
      stopSession: id => stop(id), requestShutdown() {}, agentRuntimeDaemonServices: { dispatch } });
    address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const { record } = await harness.spawnSession(sessionId);
      await stopBound.promise;
      const retainedAgent = createAgentSessionRunnerFactoryBinding({
        v: 1, pluginId: 'acme.plugin', pluginVersion: '1.2.3', agentId: 'acme-agent', localAgentId: 'acme-agent',
        sourceCustody: { kind: 'managed', immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'npm' },
        locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
        normalizedModulePath: '/immutable/acme/runtime.mjs', loadMode: 'immutable-js',
      });
      const runner = { pid: record.pid, processStartTimeMs: record.processStartTimeMs!,
        processCommandHash: record.processCommandHash!, snapshotIdentity: 'snapshot:hosted-preparing' };
      const authorityPath = await createAgentRuntimeDaemonServiceAuthorityPath(configuration);
      const authority = await publishAgentRuntimeDaemonServiceAuthority({
        ...configuration, path: authorityPath, sessionId, runner, retainedAgent, capability,
        httpPort: Number(new URL(address).port), readPluginHardRevocationRevision: async () => 0,
      });
      record.agentRuntimeDaemonServiceAuthorityFilePath = authorityPath;
      record.agentRuntimeDaemonServiceCapabilityHash = authority.capabilityDigest;
      record.runnerAgentSourceCustodyV1 = retainedAgent.sourceCustody;
      record.runnerAgentInvocationContext = { cwd: testHome, environment: {}, providerBindingActive: false };
      const response = await app.inject({ method: 'POST', url: '/stop',
        headers: { 'x-happier-daemon-token': controlToken }, payload: { stopSessions: true } });
      expect(response.json()).toEqual({ status: 'stopping', sessionResults: [
        { sessionId, result: { status: 'stopped' } },
      ] });
      await expect(prepared.promise).resolves.toEqual({
        status: 503, body: { ok: false, errorCode: 'daemon_shutting_down' },
      });
      expect(dispatch).not.toHaveBeenCalled();
      expect(harness.tracked.has(record.trackingKey)).toBe(false);
    } finally {
      prepare.resolve();
      drain.beginShutdown();
      await app.close();
    }
  });

  it('settles Stop when the old Session host exits during handover', { timeout: 120_000 }, async () => {
    const beforeSignal = Promise.withResolvers<void>();
    const continueStop = Promise.withResolvers<void>();
    const harness = await createHarness();
    harness.setExitObserver(observeHostedStartupExit(harness));
    const sessionId = 'stop-handing-over';
    const { record } = await harness.spawnSession(sessionId);
    const stop = createStopSession({
      trackedSessionsByKey: harness.tracked,
      waitForTrackedRunnersExit: async () => { throw new Error('Expected hosted End observation'); },
    });
    try {
      const stopping = stop(sessionId, { beforeSignalExactTrackedRunner: async () => {
        beforeSignal.resolve();
        await continueStop.promise;
        return true;
      } });
      await beforeSignal.promise;
      await crashLatestHost(harness, { childExit: { code: SESSION_HOST_HANDOVER_EXIT_CODE, signal: null } });
      await record.hostedSession!.observed;
      expect(record.hostedSession!.hasReportedCommandEnd()).toBe(false);
      expect(record.hostedSession!.readReportedExit()).toMatchObject({ code: SESSION_HOST_HANDOVER_EXIT_CODE });
      continueStop.resolve();
      await expect(stopping).resolves.toEqual({ status: 'stopped' });
    } finally {
      continueStop.resolve();
      harness.releaseAll();
    }
  });

  it('joins exit cleanup when a reattached Session host vanishes before admitting Watch', { timeout: 120_000 }, async () => {
    const original = await createHarness();
    const sessionId = 'stop-while-host-exit-settles';
    const exitStarted = Promise.withResolvers<void>();
    const finishExit = Promise.withResolvers<void>();
    // Use the real marker created by the original daemon before it released custody.
    const { record } = await original.spawnSession(sessionId);
    const restarted = await createHarness();
    const marker = await readSessionMarker(record.trackingKey);
    if (!marker) throw new Error('Expected the original daemon to persist the launch');
    const captured = buildTrackedSessionFromMarker({
      marker, startedByFallback: 'reattached', processCommand: HOST_COMMAND,
      reattachedFromDiskMarker: true,
    });
    const observeExit = observeHostedStartupExit(restarted);
    restarted.setExitObserver(async (pid, exit) => {
      exitStarted.resolve();
      await finishExit.promise;
      await observeExit(pid, exit);
    });
    restarted.tracked.set(captured.trackingKey, captured);
    try {
      await crashLatestHost(original, { beforeExit: async () => {
        expect(restarted.adoptReattached([captured], () => false)).toBe(1);
        await exitStarted.promise;
        expect(captured.hostedSession!.readReportedExit()).toMatchObject({ reason: 'process-missing' });
        expect(captured.hostedSession!.hasReportedCommandEnd()).toBe(false);
        expect(restarted.tracked.get(captured.trackingKey)).toBe(captured);
        const stop = createStopSession({
          trackedSessionsByKey: restarted.tracked,
          waitForTrackedRunnersExit: async () => { throw new Error('Expected the hosted exit observation'); },
        });
        const beforeSignal = Promise.withResolvers<void>();
        const stopping = stop(sessionId, { beforeSignalExactTrackedRunner: async () => {
          beforeSignal.resolve();
          return true;
        } });
        await beforeSignal.promise;
        const early = await Promise.race([stopping, new Promise(resolve => setImmediate(() => resolve('pending')))]);
        finishExit.resolve();
        await expect(stopping).resolves.toEqual({ status: 'stopped' });
        expect(early).toBe('pending');
        expect(restarted.tracked.has(captured.trackingKey)).toBe(false);
      } });
    } finally {
      finishExit.resolve();
      original.releaseAll();
    }
  });

  it.each(['settling', 'retained'] as const)('joins %s retirement when a reattached Session already left its live host', { timeout: 120_000 }, async retirement => {
    const identity = await readProcessIdentityByPid(process.pid);
    if (!identity) throw new Error('Expected the current host process identity');
    const original = await createHarness(undefined, undefined, undefined, {}, HOST_COMMAND,
      async pid => ({ pid, processStartTimeMs: identity.processStartTimeMs, command: HOST_COMMAND }));
    const sessionId = 'stop-after-hosted-command-left';
    const exitStarted = Promise.withResolvers<void>();
    const finishExit = Promise.withResolvers<void>();
    try {
      const { record } = await original.spawnSession(sessionId);
      const sibling = await original.spawnSession('stop-after-hosted-command-left-sibling');
      const marker = await readSessionMarker(record.trackingKey);
      const siblingMarker = await readSessionMarker(sibling.record.trackingKey);
      if (!marker || !siblingMarker) throw new Error('Expected both launches to have persisted markers');
      await expect(record.hostedSession!.end()).resolves.toEqual({ status: 'termination_requested' });
      await record.hostedSession!.observed;
      expect(original.hosts[0]!.host.watchSession(record.trackingKey)).toBeNull();
      expect(original.hosts[0]!.host.watchSession(sibling.record.trackingKey)).not.toBeNull();

      const restarted = await createHarness();
      const [captured, continuing] = [marker, siblingMarker].map(marker => buildTrackedSessionFromMarker({
        marker, startedByFallback: 'reattached', processCommand: HOST_COMMAND,
        reattachedFromDiskMarker: true,
      }));
      const observeExit = createOnChildExited({
        trackedSessionsByKey: restarted.tracked, spawnResourceCleanupByKey: restarted.spawnResourceCleanupByKey,
        sessionAttachCleanupByKey: new Map(),
        // Home has not admitted publication after the restart. The exit owner must keep
        // the marker while still retiring the command from this computer's inventory.
        getApiMachineForSessions: retirement === 'retained' ? () => null : readInactiveExitMachine,
      });
      restarted.setExitObserver(async (pid, exit) => {
        if (exit.trackingKey === captured.trackingKey) {
          exitStarted.resolve();
          if (retirement === 'settling') await finishExit.promise;
        }
        await observeExit(pid, exit);
      });
      restarted.tracked.set(captured.trackingKey, captured);
      restarted.tracked.set(continuing.trackingKey, continuing);
      expect(restarted.adoptReattached([captured, continuing], () => true)).toBe(2);
      await exitStarted.promise;
      expect(captured.hostedSession!.readReportedExit()).toMatchObject({ reason: 'process-exited', code: null, signal: null });
      if (retirement === 'retained') {
        await captured.hostedSession!.observed;
        expect(restarted.tracked.get(captured.trackingKey)).toBe(captured);
      }
      const stop = createStopSession({
        trackedSessionsByKey: restarted.tracked,
        onChildExited: observeExit,
        waitForTrackedRunnersExit: async () => { throw new Error('Expected the hosted exit observation'); },
      });
      const beforeSignal = Promise.withResolvers<void>();
      const stopping = stop(sessionId, { beforeSignalExactTrackedRunner: async () => {
        beforeSignal.resolve();
        return true;
      } });
      await beforeSignal.promise;
      const early = await Promise.race([stopping, new Promise(resolve => setImmediate(() => resolve('pending')))]);
      finishExit.resolve();
      await expect(stopping).resolves.toEqual({ status: 'stopped' });
      if (retirement === 'settling') expect(early).toBe('pending');
      expect(restarted.tracked.has(captured.trackingKey)).toBe(false);
      if (retirement === 'retained') {
        expect(await readSessionMarker(captured.trackingKey)).toMatchObject({ hostedCommandEnded: true });
      }
      expect(restarted.tracked.get(continuing.trackingKey)).toBe(continuing);
      expect(original.hosts[0]!.host.watchSession(sibling.record.trackingKey)).not.toBeNull();
      original.releaseAll();
      await Promise.all([continuing.hostedSession!.observed, sibling.record.hostedSession!.observed]);
    } finally {
      finishExit.resolve();
      original.releaseAll();
    }
  });

  it.each(['computer', 'single'] as const)('handles a replaced launch during %s Stop', { timeout: 120_000 }, async scope => {
    const captureStarted = Promise.withResolvers<void>();
    const continueStop = Promise.withResolvers<void>();
    const harness = await createHarness();
    harness.setExitObserver(observeHostedStartupExit(harness));
    const sessionId = 'stop-replaced-launch';
    const { record } = await harness.spawnSession(sessionId);
    const controlToken = 'bulk-stop-control';
    const stop = createStopSession({
      trackedSessionsByKey: harness.tracked,
      waitForTrackedRunnersExit: async () => { throw new Error('Expected hosted End observation'); },
      ownerRemainder: {
        capture: async () => { captureStarted.resolve(); await continueStop.promise; return undefined; },
        captureTree: async () => undefined,
        observeEnd: async () => ({ status: 'complete', outcomes: [] }),
        end: async () => ({ status: 'complete', outcomes: [] }),
      },
    });
    const app = createDaemonControlApp({ getChildren: () => [...harness.tracked.values()],
      machineId: 'bulk-stop-machine', controlToken, stopSession: id => stop(id),
      spawnSession: async () => { throw new Error('Unexpected spawn'); }, onHappySessionWebhook() {}, requestShutdown() {} });
    try {
      const stopping = scope === 'single' ? stop(sessionId) : app.inject({ method: 'POST', url: '/stop',
        headers: { 'x-happier-daemon-token': controlToken }, payload: { stopSessions: true } }).then(response => {
        expect(response.json()).toEqual({ status: 'stopping', sessionResults: [{ sessionId, result: { status: 'stopped' } }] });
        return { status: 'stopped' };
      });
      await captureStarted.promise;
      await expect(record.hostedSession!.end()).resolves.toEqual({ status: 'termination_requested' });
      await record.hostedSession!.observed;
      const replacement = await harness.spawnSession(sessionId);
      expect(replacement.result).toMatchObject({ type: 'success', sessionId });
      expect(replacement.record.trackingKey).not.toBe(record.trackingKey);
      continueStop.resolve();
      await expect(stopping).resolves.toEqual({ status: 'stopped' });
      expect(harness.tracked.has(replacement.record.trackingKey)).toBe(scope === 'single');
    } finally {
      continueStop.resolve();
      harness.releaseAll();
      await app.close();
    }
  });

  it('reports the Session that refuses End after stopping its sibling and cleaning up its processes', { timeout: 120_000 }, async () => {
    let refuseNextCaller = false;
    const harness = await createHarness(undefined, async () => {
      if (!refuseNextCaller) return captureProcessBirthWitness(process.pid);
      refuseNextCaller = false;
      return null;
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const refusing = await harness.spawnSession('stop-refuses-end');
    const sibling = await harness.spawnSession('stop-ends-sibling');
    const endRemainder = vi.fn(async () => ({ status: 'complete' as const, outcomes: [] }));
    const stop = createStopSession({
      trackedSessionsByKey: harness.tracked,
      waitForTrackedRunnersExit: async () => { throw new Error('Expected hosted End observation'); },
      ownerRemainder: {
        capture: async owner => {
          if (owner.kind === 'session' && owner.sessionId === refusing.record.happySessionId) refuseNextCaller = true;
          return undefined;
        },
        captureTree: async () => undefined,
        observeEnd: async () => ({ status: 'complete', outcomes: [] }),
        end: endRemainder,
      },
    });
    const app = createDaemonControlApp({ getChildren: () => [...harness.tracked.values()],
      machineId: 'bulk-stop-machine', controlToken: 'bulk-stop-control', stopSession: id => stop(id),
      spawnSession: async () => { throw new Error('Unexpected spawn'); }, onHappySessionWebhook() {},
      requestShutdown: () => { throw new Error('The refusing Session must retain its daemon'); } });
    try {
      const response = await app.inject({ method: 'POST', url: '/stop',
        headers: { 'x-happier-daemon-token': 'bulk-stop-control' }, payload: { stopSessions: true } });
      const result = response.json();
      expect(result.status).toBe('session_cleanup_incomplete');
      await expect(throwIfDaemonStopRefused(result)).rejects.toMatchObject({
        incompleteSessions: [{ sessionId: refusing.record.happySessionId,
          result: { status: 'incomplete', reason: 'runner_signal_incomplete' } }],
        message: expect.stringContaining('stop-refuses-end (runner_signal_incomplete)'),
      });
      expect(harness.tracked.has(refusing.record.trackingKey)).toBe(true);
      expect(harness.tracked.has(sibling.record.trackingKey)).toBe(false);
      expect(endRemainder).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: sibling.record.happySessionId }, undefined);
    } finally {
      harness.releaseAll();
      await app.close();
    }
  });

  it('reports an early hosted startup Stop refusal and shares the accepted retry while a sibling starts', { timeout: 120_000 }, async () => {
    const registerStop = Promise.withResolvers<void>();
    const stopReady = Promise.withResolvers<void>();
    const stopRequested = Promise.withResolvers<void>();
    const finishCommand = Promise.withResolvers<void>();
    const finishSibling = Promise.withResolvers<void>();
    const onStop = vi.fn(async () => {
      stopRequested.resolve();
      await finishCommand.promise;
    });
    let refuseNextCaller = false;
    const readCaller = async () => {
      if (!refuseNextCaller) return captureProcessBirthWitness(process.pid);
      refuseNextCaller = false;
      return null;
    };
    const harness = await createHarness(undefined, readCaller, async () => {
      if (sessionProcessEnvironment().HAPPIER_TEST_STARTUP_STOP_SIBLING) {
        await finishSibling.promise;
        return;
      }
      await registerStop.promise;
      bindHostedSessionStop(onStop);
      stopReady.resolve();
      await finishCommand.promise;
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const stop = createStopSession({ trackedSessionsByKey: harness.tracked });
    const targetId = 'stop-before-hosted-registration';
    const siblingId = 'sibling-during-hosted-stop';
    const consumer = await startManagedProviderConsumerApplication({
      signal: new AbortController().signal,
      endpointUrl: 'https://provider.test/v1/messages',
      credentialTransport: { destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } },
      request: async () => ({ ok: true, response: {
        ok: true, status: 200, statusText: 'OK', headers: {},
        body: new Response('provider available').body!,
      } }),
    });
    const closeConsumer = vi.fn(consumer.cleanup);
    const resources = createProviderLaunchResourceScope();
    resources.register(closeConsumer);
    const useConsumer = async () => {
      const response = await fetch(consumer.endpointUrl, { headers: { authorization: consumer.renderedCredential } });
      expect(response.status).toBe(200);
      return await response.text();
    };
    try {
      const target = await startUnacknowledgedHostedSession(harness, targetId, undefined, resources);
      const commandSecretTarget = admitHostedCommandSecret(harness, target.record);
      const sibling = await startUnacknowledgedHostedSession(harness, siblingId, { HAPPIER_TEST_STARTUP_STOP_SIBLING: '1' });
      const host = harness.hosts[0]!;
      expect(target.record.pid).toBe(sibling.record.pid);
      expect(await useConsumer()).toBe('provider available');
      let refusal: unknown;
      refuseNextCaller = true;
      void stop(targetId).then(result => { refusal = result; });
      await expect.poll(() => refusal, { timeout: 15_000 }).toEqual({ status: 'incomplete', reason: 'runner_signal_incomplete' });
      expect(harness.tracked.get(target.record.trackingKey)).toBe(target.record);
      expect(host.host.watchSession(target.record.trackingKey)).not.toBeNull();
      expect(await useConsumer()).toBe('provider available');
      const commandSecretPath = await deliverHostedCommandSecret(commandSecretTarget);

      registerStop.resolve();
      await stopReady.promise;
      const stopping = Promise.all([stop(targetId), stop(targetId)]);
      await stopRequested.promise;
      expect(harness.tracked.get(target.record.trackingKey)).toBe(target.record);
      finishCommand.resolve();
      await expect(stopping).resolves.toEqual([{ status: 'stopped' }, { status: 'stopped' }]);
      expect(onStop).toHaveBeenCalledOnce();
      await expect(target.pending).resolves.toMatchObject({ type: 'error' });
      expect(harness.tracked.has(target.record.trackingKey)).toBe(false);
      expect(consumer.isCurrent()).toBe(false);
      expect(closeConsumer).toHaveBeenCalledOnce();
      await expect(readFile(commandSecretPath)).rejects.toMatchObject({ code: 'ENOENT' });

      expect(harness.awaiters.has(sibling.record.trackingKey)).toBe(true);
      expect(host.host.watchSession(sibling.record.trackingKey)).not.toBeNull();
      expect(host.exit).not.toHaveBeenCalled();
      await harness.report(siblingId, { hostPid: sibling.record.pid, path: testHome, startedBy: 'daemon' } as Metadata,
        undefined, undefined, sibling.record.trackingKey);
      await expect(sibling.pending).resolves.toMatchObject({ type: 'success', sessionId: siblingId });
    } finally {
      registerStop.resolve();
      finishCommand.resolve();
      finishSibling.resolve();
      await consumer.cleanup();
    }
  });

  it.each(['startup', 'ready'] as const)('retries retained %s hosted exit cleanup on explicit Stop', { timeout: 120_000 }, async (phase) => {
    const finishTarget = Promise.withResolvers<void>();
    const finishSibling = Promise.withResolvers<void>();
    const stopReady = Promise.withResolvers<void>();
    const endTarget = vi.fn(async () => { finishTarget.resolve(); });
    const failureCause = { code: 'RUNNER_AGENT_SESSION_RUNTIME_SOURCE_MISSING',
      phase: 'client_start' as const, failureReason: 'unknown' as const };
    const harness = await createHarness(undefined, undefined, async () => {
      if (sessionProcessEnvironment().HAPPIER_TEST_EXIT_CLEANUP_SIBLING) {
        await finishSibling.promise;
        return;
      }
      bindHostedSessionStop(endTarget);
      stopReady.resolve();
      await finishTarget.promise;
      endSessionCommand(reportSessionRunnerFailure(Object.assign(new Error('Runner failed'), { failureCause })));
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const sessionId = `hosted-retry-exit-cleanup-${phase}`;
    const stop = createStopSession({
      trackedSessionsByKey: harness.tracked, onChildExited: harness.onChildExited,
      waitForTrackedRunnersExit: async () => { throw new Error('Hosted Stop must use its Session end observer'); },
    });
    const processAction = createSessionProcessActionLifecycle({
      trackedSessionsByKey: harness.tracked, stopSession: stop,
      markStopRequested: () => {}, prepareStopIntent: async () => {}, endWaitingStart: async () => {}, registerPhysicalStopEffect: () => {},
    });
    const resource = join(testHome, `${sessionId}-resource`);
    try {
      const sibling = await harness.spawnSession(`${sessionId}-sibling`, { HAPPIER_TEST_EXIT_CLEANUP_SIBLING: '1' });
      const target = phase === 'startup'
        ? await startUnacknowledgedHostedSession(harness, sessionId)
        : await harness.spawnSession(sessionId);
      const { record } = target;
      await stopReady.promise;
      expect(harness.hosts).toHaveLength(1);
      expect(record.pid).toBe(sibling.record.pid);
      expect(sibling.result).toMatchObject({ type: 'success' });
      if ('result' in target) expect(target.result).toMatchObject({ type: 'success', sessionId });
      if (record.processStartTimeMs === undefined) throw new Error('Expected the hosted process birth');
      const targetStop = { sessionId, pid: record.pid, start: { startTimeMs: record.processStartTimeMs } };
      const host = harness.hosts[0]!;
      await writeFile(resource, 'owned by the target');
      const cleanup = vi.fn(async () => { await rm(resource); })
        .mockRejectedValueOnce(Object.assign(new Error('Temporary file removal failure'), { code: 'EBUSY' }));
      expect(registerSessionSpawnResourceCleanup({
        trackingKey: record.trackingKey, spawnResourceCleanupByKey: harness.spawnResourceCleanupByKey,
        isCurrentOwner: () => harness.tracked.get(record.trackingKey) === record, cleanup,
      })).not.toBeNull();

      const firstReason = phase === 'startup' ? 'runner_signal_incomplete' : 'runner_exit_timeout';
      await expect(processAction.stopExactSession(targetStop)).resolves.toEqual({ status: 'incomplete', reason: firstReason });
      expect(harness.tracked.get(record.trackingKey)).toBe(record);
      expect(host.host.watchSession(record.trackingKey)).toBeNull();
      expect(harness.exits).toEqual([{ pid: record.pid, exit: expect.objectContaining({ trackingKey: record.trackingKey, failureCause }) }]);
      await expect(readFile(resource, 'utf8')).resolves.toBe('owned by the target');

      await expect(processAction.stopExactSession(targetStop)).resolves.toEqual({ status: 'stopped' });
      expect(harness.tracked.has(record.trackingKey)).toBe(false);
      expect(harness.exits).toEqual([harness.exits[0], harness.exits[0]]);
      await expect(readFile(resource)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(endTarget).toHaveBeenCalledOnce();
      expect(harness.tracked.get(sibling.record.trackingKey)).toBe(sibling.record);
      expect(host.host.watchSession(sibling.record.trackingKey)).not.toBeNull();
      expect(host.exit).not.toHaveBeenCalled();
    } finally {
      finishTarget.resolve();
      finishSibling.resolve();
      await rm(resource, { force: true });
    }
  });

  it('preserves ready hosted command-secret delivery when Stop is definitively refused', { timeout: 120_000 }, async () => {
    const finishCommand = Promise.withResolvers<void>();
    let refuseNextCaller = false;
    const readCaller = async () => {
      if (!refuseNextCaller) return captureProcessBirthWitness(process.pid);
      refuseNextCaller = false;
      return null;
    };
    const harness = await createHarness(undefined, readCaller, async () => { await finishCommand.promise; });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const sessionId = 'ready-hosted-stop-refused';
    const { record, result } = await harness.spawnSession(sessionId);
    try {
      expect(result).toMatchObject({ type: 'success', sessionId });
      const target = admitHostedCommandSecret(harness, record);
      const before = await deliverHostedCommandSecret(target);
      const stop = createStopSession({
        trackedSessionsByKey: harness.tracked,
        retireUpstreamAuthorityBeforeProcessStop: trackingKey => retireUpstreamAuthorityBeforeProcessStop({
          trackingKey, spawnResourceCleanupByKey: harness.spawnResourceCleanupByKey,
        }),
      });
      const processAction = createSessionProcessActionLifecycle({
        trackedSessionsByKey: harness.tracked, stopSession: stop,
        markStopRequested: () => {}, prepareStopIntent: async () => {}, endWaitingStart: async () => {}, registerPhysicalStopEffect: () => {},
      });
      if (record.processStartTimeMs === undefined) throw new Error('Expected the hosted process birth');
      refuseNextCaller = true;
      await expect(processAction.stopExactSession({ sessionId, pid: record.pid, start: { startTimeMs: record.processStartTimeMs } }))
        .resolves.toEqual({ status: 'incomplete', reason: 'runner_signal_incomplete' });
      const after = await deliverHostedCommandSecret(target);
      await expect(readFile(before, 'utf8')).resolves.toBe('hosted-command-secret-fixture');

      finishCommand.resolve();
      await record.hostedSession!.observed;
      await expect(readFile(before)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(after)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      finishCommand.resolve();
      await record.hostedSession!.observed;
    }
  });

  it('keeps command-secret delivery fenced when an overlapping hosted Stop accepts termination', { timeout: 120_000 }, async () => {
    const firstEndArrived = Promise.withResolvers<void>();
    const refuseFirstEnd = Promise.withResolvers<void>();
    const terminationRequested = Promise.withResolvers<void>();
    const finishCommand = Promise.withResolvers<void>();
    let holdNextEnd = false;
    const harness = await createHarness(undefined, async () => {
      if (holdNextEnd) {
        holdNextEnd = false;
        firstEndArrived.resolve();
        await refuseFirstEnd.promise;
        return null;
      }
      return captureProcessBirthWitness(process.pid);
    }, async () => {
      bindHostedSessionStop(async () => { terminationRequested.resolve(); });
      await finishCommand.promise;
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const sessionId = 'ready-hosted-overlapping-stop';
    const { record, result } = await harness.spawnSession(sessionId);
    const releaseDeadline = controlHostedStopDeadline();
    try {
      expect(result).toMatchObject({ type: 'success', sessionId });
      const target = admitHostedCommandSecret(harness, record);
      const stop = createStopSession({
        trackedSessionsByKey: harness.tracked,
        waitForTrackedRunnersExit: async () => { throw new Error('Hosted Stop must use its Session end observer'); },
      });
      holdNextEnd = true;
      const refused = stop(sessionId);
      await firstEndArrived.promise;
      const accepted = stop(sessionId);
      await terminationRequested.promise;
      refuseFirstEnd.resolve();
      await expect(refused).resolves.toEqual({ status: 'incomplete', reason: 'runner_signal_incomplete' });
      await expect(target.deliver({ variable: 'API_TOKEN', value: 'overlapping-stop-fixture' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      finishCommand.resolve();
      await expect(accepted).resolves.toEqual({ status: 'stopped' });
    } finally {
      releaseDeadline();
      refuseFirstEnd.resolve();
      finishCommand.resolve();
      await record.hostedSession!.observed;
    }
  });

  it('completes shutdown drain with incomplete retirement when the hosted startup refuses Stop', { timeout: 120_000 }, async () => {
    const finishCommand = Promise.withResolvers<void>();
    let refuseNextCaller = false;
    const readCaller = async () => {
      if (!refuseNextCaller) return captureProcessBirthWitness(process.pid);
      refuseNextCaller = false;
      return null;
    };
    const harness = await createHarness(undefined, readCaller, async () => { await finishCommand.promise; });
    harness.setExitObserver(observeHostedStartupExit(harness));
    try {
      const { record, pending } = await startUnacknowledgedHostedSession(harness, 'drain-before-hosted-registration');
      const incomplete = { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: 'Incomplete startup retirement' } as const;
      const drain = createBeforeShutdownDrain({
        trackedSessionsByKey: harness.tracked, spawnAwaiterByKey: harness.awaiters,
        spawnResultResolverByKey: harness.resolvers, spawnWebhookTimeoutByKey: harness.timeouts,
        shutdownSpawnDrainGraceMs: 0, shutdownSpawnDrainPollMs: 0, getApiMachineForSessions: () => null,
        buildUnexpectedSpawnResult: errorMessage => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage }),
        buildIncompleteRetirementResult: () => incomplete,
      });
      let drained = false;
      refuseNextCaller = true;
      void drain().then(() => { drained = true; });
      await expect.poll(() => drained, { timeout: 15_000 }).toBe(true);
      await expect(pending).resolves.toEqual(incomplete);
      expect(harness.awaiters.has(record.trackingKey)).toBe(false);
      expect(harness.tracked.get(record.trackingKey)).toBe(record);
      expect(harness.hosts[0]!.host.watchSession(record.trackingKey)).not.toBeNull();
    } finally {
      finishCommand.resolve();
    }
  });

  it('settles hosted startup Stop when the exact command end races its refusal', { timeout: 120_000 }, async () => {
    const finishCommand = Promise.withResolvers<void>();
    const sawExit = Promise.withResolvers<void>();
    const settleExit = Promise.withResolvers<void>();
    let onNextPeerRead: (() => Promise<void>) | undefined;
    const harness = await createHarness(undefined, async () => {
      const onRead = onNextPeerRead;
      onNextPeerRead = undefined;
      await onRead?.();
      return captureProcessBirthWitness(process.pid);
    }, async () => { await finishCommand.promise; });
    const observeExit = observeHostedStartupExit(harness);
    harness.setExitObserver(async (pid, exit) => {
      sawExit.resolve();
      await settleExit.promise;
      await observeExit(pid, exit);
    });
    const sessionId = 'hosted-startup-stop-end-race';
    try {
      const { record, pending } = await startUnacknowledgedHostedSession(harness, sessionId);
      onNextPeerRead = async () => {
        finishCommand.resolve();
        await sawExit.promise;
      };
      const stop = createStopSession({ trackedSessionsByKey: harness.tracked });
      const stopping = stop(sessionId);
      await sawExit.promise;
      expect(record.hostedSession!.hasReportedCommandEnd()).toBe(true);
      expect(harness.tracked.get(record.trackingKey)).toBe(record);
      settleExit.resolve();
      await expect(stopping).resolves.toEqual({ status: 'stopped' });
      await expect(pending).resolves.toMatchObject({ type: 'error' });
      expect(harness.tracked.has(record.trackingKey)).toBe(false);
    } finally {
      finishCommand.resolve();
      settleExit.resolve();
    }
  });

  it('reports incomplete when only the hosted startup Stop response is lost, then observes the command end', { timeout: 120_000 }, async () => {
    const finishCommand = Promise.withResolvers<void>();
    const finishSibling = Promise.withResolvers<void>();
    const droppedResponse = Promise.withResolvers<boolean>();
    let watchSockets: ReadonlySet<import('node:net').Socket>;
    const harness = await createHarness(undefined, undefined, async () => {
      if (sessionProcessEnvironment().HAPPIER_TEST_STARTUP_STOP_SIBLING) {
        await finishSibling.promise;
        return;
      }
      bindHostedSessionStop(async () => {
        // This is the one new socket, serving End. Keep both Add/Watch connections alive.
        const endSockets = [...hostSockets].filter(socket => !watchSockets.has(socket));
        if (endSockets.length === 1) endSockets[0]!.destroy();
        droppedResponse.resolve(endSockets.length === 1);
      });
      await finishCommand.promise;
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const closeResource = vi.fn();
    const resources = createProviderLaunchResourceScope();
    resources.register(closeResource);
    const targetId = 'hosted-startup-stop-lost-reply';
    const siblingId = 'sibling-during-lost-stop-reply';
    try {
      const target = await startUnacknowledgedHostedSession(harness, targetId, undefined, resources);
      const sibling = await startUnacknowledgedHostedSession(harness, siblingId, { HAPPIER_TEST_STARTUP_STOP_SIBLING: '1' });
      const host = harness.hosts[0]!;
      const commandSecretTarget = admitHostedCommandSecret(harness, target.record);
      watchSockets = new Set(hostSockets);
      let outcome: unknown;
      const stop = createStopSession({ trackedSessionsByKey: harness.tracked });
      void stop(targetId).then(result => { outcome = result; });
      await expect(droppedResponse.promise).resolves.toBe(true);
      await expect.poll(() => outcome, { timeout: 15_000 }).toEqual({ status: 'incomplete', reason: 'runner_signal_incomplete' });
      expect(harness.tracked.get(target.record.trackingKey)).toBe(target.record);
      expect(closeResource).not.toHaveBeenCalled();
      await expect(commandSecretTarget.deliver({ variable: 'API_TOKEN', value: 'uncertain-stop-fixture' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });

      finishCommand.resolve();
      await target.record.hostedSession!.observed;
      expect(target.record.hostedSession!.hasReportedCommandEnd()).toBe(true);
      expect(harness.tracked.has(target.record.trackingKey)).toBe(false);
      expect(closeResource).toHaveBeenCalledOnce();
      await expect(target.pending).resolves.toMatchObject({ type: 'error' });
      expect(host.exit).not.toHaveBeenCalled();
      expect(host.host.watchSession(sibling.record.trackingKey)).not.toBeNull();
      await harness.report(siblingId, { hostPid: sibling.record.pid, path: testHome, startedBy: 'daemon' } as Metadata,
        undefined, undefined, sibling.record.trackingKey);
      await expect(sibling.pending).resolves.toMatchObject({ type: 'success', sessionId: siblingId });
    } finally {
      finishCommand.resolve();
      finishSibling.resolve();
    }
  });

  it('settles hosted startup Stop after observing the host process exit', { timeout: 120_000 }, async () => {
    const stopRequested = Promise.withResolvers<void>();
    const finishCommand = Promise.withResolvers<void>();
    const harness = await createHarness(undefined, undefined, async () => {
      bindHostedSessionStop(async () => { stopRequested.resolve(); });
      await finishCommand.promise;
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const sessionId = 'hosted-startup-stop-host-loss';
    const releaseDeadline = controlHostedStopDeadline();
    try {
      const { record, pending } = await startUnacknowledgedHostedSession(harness, sessionId);
      const stop = createStopSession({ trackedSessionsByKey: harness.tracked });
      const stopping = stop(sessionId);
      await stopRequested.promise;
      await crashLatestHost(harness);
      await expect(stopping).resolves.toEqual({ status: 'stopped' });
      await expect(pending).resolves.toMatchObject({ type: 'error' });
      expect(record.hostedSession!.readReportedExit()).toMatchObject({ signal: 'SIGKILL' });
      expect(record.hostedSession!.hasReportedCommandEnd()).toBe(false);
      expect(harness.tracked.has(record.trackingKey)).toBe(false);
    } finally {
      releaseDeadline();
      finishCommand.resolve();
    }
  });

  it('settles active hosted Stop after observing the host process exit before signalling', { timeout: 120_000 }, async () => {
    let onNextPeerRead: (() => Promise<void>) | undefined;
    const harness = await createHarness(undefined, async () => {
      const onRead = onNextPeerRead;
      onNextPeerRead = undefined;
      await onRead?.();
      return captureProcessBirthWitness(process.pid);
    });
    const { record } = await harness.spawnSession('stop-during-host-loss');
    const host = harness.hosts[0]!;
    const hosted = record.hostedSession!;
    harness.setExitObserver(observeHostedStartupExit(harness));
    const stop = createStopSession({
      trackedSessionsByKey: harness.tracked,
      waitForTrackedRunnersExit: async () => { throw new Error('Hosted Stop must use its Session end observer'); },
    });
    const releaseDeadline = controlHostedStopDeadline();
    try {
      onNextPeerRead = async () => {
        expect(harness.tracked.get(record.trackingKey)).toBe(record);
        await crashLatestHost(harness);
      };
      await expect(stop(record.happySessionId!)).resolves.toEqual({ status: 'stopped' });
      await hosted.observed;
      expect(hosted.readReportedExit()).toMatchObject({ signal: 'SIGKILL' });
      expect(harness.tracked.has(record.trackingKey)).toBe(false);
      expect(hosted.hasReportedCommandEnd()).toBe(false);
    } finally {
      releaseDeadline();
      harness.releaseAll();
      host.process.emit('SIGTERM');
      await host.host.whenEnded;
    }
  });

  it('admits an idle hosted Session when its Linux scope belongs to Happier', { timeout: 120_000 }, async () => {
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    const harness = await createHarness();
    let hosted: TrackedSession | undefined;
    try {
      const sessionId = 'guard-idle-hosted';
      const { record, result } = await harness.spawnSession(sessionId);
      hosted = record;
      expect(result).toMatchObject({ type: 'success', sessionId });
      const marker = await readSessionMarker(record.trackingKey);
      expect(marker).toMatchObject({ pid: record.pid, happySessionId: sessionId, processCommand: HOST_COMMAND });
      if (record.processStartTimeMs === undefined) throw new Error('Expected witnessed host birth');
      const daemonPid = SUPERVISOR_PID + 1;
      const platform = 'linux';
      const daemonScopeKey = resolveProcessOwnerScopeKey(testHome, platform);
      const ownerTag = formatProcessOwnerTag({ happierHomeDir: testHome, owner: { kind: 'happier' }, platform });
      const scope = createHappierLinuxScopeName(ownerTag);
      const principal = { kind: 'uid', value: '1000' } as const;
      // Idle time starts when this daemon accepted the Session's runner.
      const acceptedAt = record.sessionAcceptedAtMs;
      if (acceptedAt === undefined) throw new Error('Expected an accepted Session');
      const now = acceptedAt + 1;
      // Only native observation is simulated. Spawn, marker publication, process custody and Guard read the real Session.
      const runtimeOwnership = createProcessOwnershipRuntime({ platform, selfPid: daemonPid, daemonScopeKey,
        listRoots: snapshot => listHappierProcessRoots({ snapshot, platform, selfPid: daemonPid, daemonScopeKey,
          bootTimeMs: 0, trackedSessions: harness.tracked.values() }) });
      const ownership = await runtimeOwnership.resolveSnapshot({ status: 'ok', capturedAtMs: now, logicalCpus: 1, rows: [
        { pid: daemonPid, ppid: 1, start: { startTimeMs: 1 }, principal, name: 'happier', ownerTag, memory: null, cpuTimeUs: null },
        { pid: record.pid, ppid: daemonPid, start: { startTimeMs: record.processStartTimeMs }, principal,
          name: 'happier', ownerTag, cgroup: `/user.slice/${scope}`, memory: null, cpuTimeUs: null },
      ] });
      const inventory = { coverage: 'complete' as const, items: (['session', 'input', 'agents', 'attention'] as const)
        .map(category => ({ category, ownerRef: record, state: 'settled' as const, settledAt: 1,
          attribution: { kind: 'unknown' as const } })) };
      const readFacts = createReadGuardFacts({ trackedSessions: () => harness.tracked.values(), readBrowsers: () => [],
        readInventory: async () => inventory,
        readServices: async () => normalizeLocalServiceScan({ machineId: 'm', now, previous: null,
          workspaces: [], ownership: [], listeners: [], processes: new Map() }),
        readSessionEligibility: tracked => evaluateSessionEligibility({ tracked, inventory, draft: { status: 'absent' }, resume: {
          sessionId, rawSession: { machineId: 'm', path: testHome },
          metadata: { runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: { backendMode: 'agentSdk' } },
            machineId: 'm', path: testHome, flavor: 'claude', claudeSessionId: 'native-resume' },
        } }),
      });
      const facts = await readFacts({ ownership, inventory });
      const target = facts.targets.find(target => target.kind === 'session');
      expect(target).toMatchObject({ eligibility: { eligible: true }, root: { live: true, pid: record.pid } });
      const idlePlan = planIdleSessions({ ...facts, policy: { enabled: true, afterMs: 60_000, warnBeforeMs: 0 },
        now, keepRunningAnchors: new Map() });
      const pressurePlan = planGuard({ ...facts, policy: MachineGuardPolicyV1Schema.parse({}).memoryGuard, now });
      expect({ idleStopAt: idlePlan.items.map(item => item.stopAt), exclusion: pressurePlan.ladder.excluded[0]?.reason })
        .toEqual({ idleStopAt: [acceptedAt + 60_000], exclusion: 'footprint_unknown' });
    } finally {
      harness.releaseAll();
      await hosted?.hostedSession?.observed;
      await runtime.dispose();
    }
  });

  it.each(['launched', 'reattached'] as const)('refreshes only the selected Session in a shared host (%s)', { timeout: 120_000 }, async placement => {
    const first = await createHarness();
    const a = await first.spawnSession('refresh-a');
    const b = await first.spawnSession('refresh-b');
    const liveHost = first.hosts.at(-1)!;
    const launchesBeforeRefresh = census.hostLaunches;
    let daemon = first;
    let selected = a.record;
    let peer = b.record;
    if (placement === 'reattached') {
      daemon = await createHarness();
      const reattached: TrackedSession[] = [a.record, b.record].map(record => ({
        trackingKey: record.trackingKey, pid: record.pid, happySessionId: record.happySessionId,
        startedBy: 'daemon', processStartTimeMs: 1_000, processCommand: HOST_COMMAND,
        reattachedFromDiskMarker: true, spawnOptions: { directory: testHome },
      }));
      for (const session of reattached) daemon.tracked.set(session.trackingKey, session);
      expect(daemon.adoptReattached(reattached)).toBe(2);
      [selected, peer] = [reattached[0]!, reattached[1]!];
    }
    // Model the OS signal boundary without ever signalling this test process.
    // The old PID restart path terminates the real in-process host and its peers.
    const processKill = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 'SIGTERM' && Math.abs(pid) === process.pid) {
        liveHost.process.emit('SIGTERM');
        return true;
      }
      return processKill(pid, signal);
    });
    try {
      await expect(requestConnectedServiceSessionRestartSignal({
        pid: selected.pid, delayMs: 0, preferProcessGroup: true,
        hostedSession: selected.hostedSession,
        onSignalFailure: error => { throw error; },
      })).resolves.toEqual({ status: 'requested' });
      expect(kill.mock.calls.filter(([, signal]) => signal === 'SIGTERM')).toEqual([]);
      await selected.hostedSession!.observed;
      expect(daemon.exits.map(({ exit }) => exit.trackingKey)).toEqual([selected.trackingKey]);
      expect(liveHost.exit).not.toHaveBeenCalled();

      const replacement = await daemon.spawnSession('refresh-a');
      expect(replacement.result).toMatchObject({ type: 'success', sessionId: 'refresh-a' });
      expect(replacement.record.trackingKey).not.toBe(selected.trackingKey);
      expect(replacement.record.pid).toBe(peer.pid);
      expect(census.hostLaunches).toBe(launchesBeforeRefresh);
      expect(daemon.exits.map(({ exit }) => exit.trackingKey)).toEqual([selected.trackingKey]);
      first.releaseAll();
      daemon.releaseAll();
      await Promise.all([peer.hostedSession!.observed, replacement.record.hostedSession!.observed]);
    } finally {
      kill.mockRestore();
      first.releaseAll();
      daemon.releaseAll();
    }
  });

  it.each([0, 1, 'pending Run', 'surviving Agent'] as const)('ends the active turn on App Stop with cleanup result %s', { timeout: 120_000 }, async failure => {
    const ready = new Set<string>();
    const closed: string[] = [];
    const turnId = 'running-answer';
    const partial = 'This first part of the answer stays.';
    let activeAnswer: {
      runtime: ReturnType<typeof createNativeAgentSessionOperations>;
      session: ReturnType<typeof createLifecycleParams>['session'];
      permission: ProviderEnforcedPermissionHandler;
    } | undefined;
    let releaseRun!: () => void;
    const pendingRun = new Promise<void>(resolve => { releaseRun = resolve; });
    let releaseAttempts = 0;
    let runReleaseAttempts = 0;
    let siblingAnswers = 0;
    const harness = await createHarness(undefined, undefined, async () => {
      const sessionId = sessionProcessEnvironment().STOPCLEAN_SESSION;
      if (!sessionId) throw new Error('Missing fixture Session');
      const base = createLifecycleParams({ sessionId, runPermissionModePromptLoopFn: runPermissionModePromptLoop });
      let watch: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      let sequence = 0;
      const emit = (event: Readonly<Record<string, unknown>>) => watch?.(AgentSessionRuntimeEventV1Schema.parse({
        ...event, sessionId, sequence: ++sequence, emittedAtMs: Date.now(),
      }));
      const runtime = createNativeAgentSessionOperations({
        async send(request) {
          emit({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
          emit({ kind: 'turn-start', turnId, startedBy: 'host' });
          emit({ kind: 'message-delta', turnId, channel: 'assistant', text: partial });
          return { status: 'admitted' };
        },
        watch(listener) { watch = listener; return { dispose() { watch = undefined; } }; },
        dispose() {
          if (sessionId !== 'target') return;
          ++releaseAttempts;
          if (failure === 'surviving Agent') throw new Error('Native release failed before the provider closed');
          // A provider can report its own cancellation as its connection closes.
          emit({ kind: 'turn-cancelled', turnId, cause: 'providerCancelled' });
          if (failure === 'pending Run') {
            emit({ kind: 'runtime-ended', cause: 'connectionLost', retryable: false });
          }
          if (failure === 1) throw new Error('Native release failed');
        },
      }, sessionId, undefined, undefined, undefined, undefined, undefined, {
        context: {} as AgentSessionRuntimeContext, cwd: testHome, connectedAccounts: [],
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
        cancellation: { declared: true, cancel: async request => {
          if (failure !== 'surviving Agent') {
            emit({ kind: 'turn-cancelled', turnId: request.turnId, cause: 'providerCancelled' });
          }
          return { status: 'requested', turnId: request.turnId };
        } },
        configuration: { declared: false }, compaction: { capability: null },
      });
      const permission = sessionId === 'target' ? new ProviderEnforcedPermissionHandler(
        Object.assign(base.session, { rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }) }),
        { logPrefix: '[Hosted Stop]' },
      ) : undefined;
      if (permission) activeAnswer = { runtime, session: base.session, permission };
      bindHostedSessionLiveWork(async () => {
        if (sessionId === 'sibling') siblingAnswers++;
        return { session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', settledAt: 1 };
      });
      await runSessionLoopLifecycle({
        ...base, runtime, hookRuntime: runtime, opts: { ...base.opts, startedBy: 'daemon' },
        ...(permission ? { permissionHandler: permission } : {}),
        session: Object.assign(base.session, {
          endSessionAndClose: async () => { closed.push(sessionId); },
          ...(sessionId === 'target' && failure === 'pending Run' ? { disposeExecutionRuns: async () => {
            runReleaseAttempts++;
            await pendingRun;
          } } : {}),
        }),
        config: { ...base.config, startRuntimeBeforeFirstPrompt: true, lifecycleHooks: { createCheckpointLifecycle: () => ({}) },
          onRuntimeStopReady: () => { ready.add(sessionId); } },
        deps: {
          ...base.deps, cleanupBackendRunResourcesFn: undefined,
          registerRunnerTerminationHandlersFn: options => registerRunnerTerminationHandlers({
            ...options, process: harness.hosts[0]!.process, exit: harness.hosts[0]!.exit, sessionExitReport: null,
          }),
        },
      });
    });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const a = await harness.spawnSession('stop-clean-a', { STOPCLEAN_SESSION: 'target' });
    const b = await harness.spawnSession('stop-clean-b', { STOPCLEAN_SESSION: 'sibling' });
    const survivor = { pid: 7102, outcome: 'survived' as const };
    const endRemainder: OwnerRemainderPort['end'] = async owner =>
      owner.kind === 'session' && owner.sessionId === 'stop-clean-a'
        ? { status: 'incomplete', outcomes: [survivor] }
        : { status: 'complete', outcomes: [] };
    const end = vi.fn(endRemainder);
    const stop = createStopSession({ trackedSessionsByKey: harness.tracked,
      waitForTrackedRunnersExit: ({ runners }) => waitForTrackedRunnerProcessesExit({
        runners, timeoutMs: 0, pollIntervalMs: 0 }),
      ...(failure === 'surviving Agent' ? { ownerRemainder: {
        capture: async () => undefined, captureTree: async () => undefined,
        observeEnd: async () => ({ status: 'incomplete' as const, outcomes: [survivor] }), end,
      } } : {}),
    });
    const stopA = () => stop('stop-clean-a', { stoppedByPerson: true });
    const answerFromSibling = async () => expect(await readLocalSessionHostLiveWork({
      hostPid: b.record.pid, trackingKey: b.record.trackingKey,
    })).toMatchObject({ session: 'settled' });
    await vi.waitFor(() => expect([...ready].sort()).toEqual(['sibling', 'target']));
    try {
      if (!activeAnswer) throw new Error('Target runtime did not start');
      const { runtime, session, permission } = activeAnswer;
      await runtime.sendTurnPrompt('Start answering', { localId: 'running-input', turnId, userMessageSeq: 1 });
      await vi.waitFor(() => expect(session.enqueueSessionTurnMutation).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'begin', turnId }),
      ));
      void permission.handleToolCall('waiting-question', 'AskUserQuestion', {
        questions: [{ question: 'Continue the running answer?', options: [{ label: 'Yes' }] }],
      }).catch(() => undefined);
      await vi.waitFor(() => expect(session.getAgentStateSnapshot()?.requests?.['waiting-question']).toBeDefined());
      await answerFromSibling();
      if (failure === 'pending Run') {
        const startedAt = performance.now();
        await expect(stopA()).resolves.toEqual({ status: 'requested' });
        expect(performance.now() - startedAt).toBeGreaterThanOrEqual(configuration.daemonStopSessionWaitForExitMs - 10);
        await expect(stopA()).resolves.toEqual({ status: 'requested' });
        expect(runReleaseAttempts).toBe(1);
        expect(closed).toEqual([]);
        expect(harness.tracked.get(a.record.trackingKey)).toBe(a.record);
        await answerFromSibling();
        releaseRun();
      }
      await expect(stopA()).resolves.toEqual(failure === 'surviving Agent'
        ? { status: 'incomplete', reason: 'runner_signal_incomplete' } : { status: 'stopped' });
      if (failure === 'surviving Agent') {
        expect(end).toHaveBeenCalledWith(expect.objectContaining({ kind: 'session', sessionId: 'stop-clean-a' }), undefined);
      }
      expect(releaseAttempts).toBe(1);
      expect(closed).toEqual(['target']);
      expect(session.settleExplicitStopTurn).toHaveBeenCalledWith(turnId, expect.any(Number));
      const committedCalls: Parameters<NonNullable<typeof session.enqueueAgentMessageCommitted>>[] =
        vi.mocked(session.enqueueAgentMessageCommitted!).mock.calls;
      const entries = committedCalls.map((call) => call[1]);
      expect(entries.filter(body => body.type === 'turn_cancelled' || body.type === 'turn_failed'))
        .toEqual([{ type: 'turn_cancelled', id: turnId, cause: 'user' }]);
      expect(entries).toContainEqual(expect.objectContaining({ type: 'message', message: partial }));
      const permissions = session.getAgentStateSnapshot();
      expect(permissions?.requests?.['waiting-question']).toBeUndefined();
      expect(permissions?.completedRequests?.['waiting-question']).toMatchObject({
        status: 'canceled', reason: 'Foreground turn stopped',
      });
      await answerFromSibling();
      if (failure === 'surviving Agent') return;
      const reopened = await harness.spawnSession('stop-clean-a', { STOPCLEAN_SESSION: 'reopened' });
      expect(reopened.record.pid).toBe(b.record.pid);
      await vi.waitFor(() => expect(ready.has('reopened')).toBe(true));
      await expect(stopA()).resolves.toEqual({ status: 'stopped' });
      expect(siblingAnswers).toBe(failure === 'pending Run' ? 3 : 2);
    } finally {
      releaseRun();
      await stopA();
      await stop('stop-clean-b');
    }
  });

  it.each(['plain', 'e2ee'] as const)('Stop retires only its Session while the shared host stays alive (%s)', { timeout: 120_000 }, async accountMode => {
    const harness = await createHarness();
    const a = await harness.spawnSession('stop-ready');
    const b = await harness.spawnSession('stop-never-ready');
    const c = await harness.spawnSession('stop-publication-refused');
    const secret = new Uint8Array(32).fill(7);
    const credentials = { token: 'fixture', encryption: accountMode === 'e2ee' ? { type: 'legacy' as const, secret } : null };
    const accountCurrentness = { mode: accountMode, version: 1, signingKeyFingerprint: null,
      contentKeyFingerprint: accountMode === 'e2ee'
        ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint)
        : null, updatedAt: 1 };
    const rawSessions = new Map([a, b, c].map(({ record }) => {
      const sessionId = record.happySessionId!;
      const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: null }), credentials, accountEncryptionMode: accountMode, agentState: null,
        metadata: { path: testHome, hostPid: record.pid, hostProcessStartTimeMs: record.processStartTimeMs,
          ...(record === a.record ? { lifecycleState: 'running', lifecycleStateSince: 1, machineId: 'machine-1',
            flavor: 'claude', claudeSessionId: 'native-stop-ready',
            runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {}, nativeExternalTranscriptSource: {
              machineId: 'machine-1', remoteSessionId: 'native-stop-ready',
              source: { kind: 'claudeConfig', configDir: testHome, projectId: 'stop-ready' },
            } } } : {}) },
        ...(accountMode === 'e2ee' ? { storedContentMode: 'e2ee', encryptionKey: secret, encryptionVariant: 'legacy' }
          : { storedContentMode: 'plain' }) });
      return [sessionId, createSessionRecordFixture({ id: sessionId, encryptionMode: accountMode, active: false,
        share: null, metadataLayoutVersion: 1, metadataVersion: 1, metadata: fields.sharedMetadata.ciphertext,
        ownerMetadata: fields.ownerMetadata, agentState: fields.agentState })] as const;
    }));
    // HTTP/socket carriers are boundaries. Session-host transport, Session end,
    // exit custody, metadata encryption/publication and Stop all remain real.
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
      data: String(url).includes('/v2/sessions/')
        ? { session: rawSessions.get(new URL(String(url)).pathname.split('/').at(-1)!) } : accountCurrentness }));
    const patch = vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
      const raw = [...rawSessions.values()].find(session => String(url).includes(session.id));
      if (!raw) throw new Error('Unknown fixture Session');
      const mutation = SessionMetadataTuplePatchV1Schema.parse(body);
      if (mutation.mode !== 'owner') throw new Error('Expected owner metadata publication');
      if (raw.id === c.record.happySessionId) {
        throw new axios.AxiosError('Private fixture publication refusal', 'ERR_BAD_REQUEST', undefined, undefined,
          { status: 403, statusText: 'Forbidden', data: {}, headers: {}, config: { headers: new axios.AxiosHeaders() } });
      }
      raw.ownerMetadata = mutation.ownerMetadata;
      raw.metadataVersion++;
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: raw.metadataVersion }, agentState: { version: raw.agentStateVersion } } };
    });
    const onExit = createOnChildExited({ trackedSessionsByKey: harness.tracked, spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: readInactiveExitMachine });
    harness.setExitObserver(onExit);
    const stop = createStopSession({ trackedSessionsByKey: harness.tracked,
      waitForTrackedRunnersExit: ({ runners }) => waitForTrackedRunnerProcessesExit({
        runners, timeoutMs: 0, pollIntervalMs: 0 }),
      retireAbsentTerminalControlServiceability: ({ sessionId, trackedSession, stoppedAt }) =>
        retireStoppedPlainRunnerControlServiceability({ sessionId, trackedSession,
          publishRetirement: expectedRunner => retireExactTerminalControlServiceability({
            credentials, sessionId, terminalMode: 'plain', expectedRunner, stoppedAt }) }),
    });
    try {
      await expect(stop(a.record.happySessionId!)).resolves.toEqual({ status: 'stopped' });
      expect(tryDecryptSessionOwnerMetadataView({ credentials, accountEncryptionMode: accountMode,
        rawSession: rawSessions.get(a.record.happySessionId!)! })).toMatchObject({ lifecycleState: 'stopped',
          terminal: { mode: 'plain', controlServiceabilityV1: { retired: true, nativeWriterSessionEndV1: {
            kind: 'happier_managed_process_state', sessionId: a.record.happySessionId,
            agentId: 'claude', address: { machineId: 'machine-1', remoteSessionId: 'native-stop-ready',
              source: { kind: 'claudeConfig', configDir: testHome, projectId: 'stop-ready' } },
            pid: b.record.pid, startedAtMs: a.record.processStartTimeMs,
          } } } });
      expect(harness.tracked.has(a.record.trackingKey)).toBe(false);
      expect(harness.tracked.has(b.record.trackingKey)).toBe(true);
      expect(harness.hosts[0]!.host.watchSession(b.record.trackingKey)).not.toBeNull();
      expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();
      await expect(stop(c.record.happySessionId!)).resolves.toEqual({ status: 'stopped' });
      expect(patch.mock.calls.some(([url]) => String(url).includes(c.record.happySessionId!))).toBe(true);
      expect(await readSessionMarker(c.record.trackingKey)).toMatchObject({
        happySessionId: c.record.happySessionId, pid: c.record.pid, processStartTimeMs: c.record.processStartTimeMs,
      });
      expect(harness.tracked.has(c.record.trackingKey)).toBe(false);
      expect(harness.hosts[0]!.host.watchSession(b.record.trackingKey)).not.toBeNull();
      expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();
      // Stop consumes the last Session's end report while the host stays available.
      await expect(stop(b.record.happySessionId!)).resolves.toEqual({ status: 'stopped' });
      expect(tryDecryptSessionOwnerMetadataView({ credentials, accountEncryptionMode: accountMode,
        rawSession: rawSessions.get(b.record.happySessionId!)! })).toMatchObject({ lifecycleState: 'stopped',
          terminal: { mode: 'plain', controlServiceabilityV1: { retired: true } } });
      expect(harness.tracked.size).toBe(0);
      expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();
    } finally {
      harness.releaseAll();
      await Promise.all([a.record.hostedSession!.observed, b.record.hostedSession!.observed, c.record.hostedSession!.observed]);
      get.mockRestore(); patch.mockRestore();
    }
  });

  it.each([
    { mode: 'direct', reason: 'process-exited', code: null, signal: 'SIGKILL' },
    { mode: 'scoped target exits', reason: 'process-exited', code: 137, signal: null },
    { mode: 'scoped supervisor is signalled', reason: 'process-missing', code: null, signal: null },
    { mode: 'adopted', reason: 'process-missing', code: null, signal: null },
  ] as const)('retries exact hosted exit cleanup after physical exit ($mode)', { timeout: 120_000 }, async ({ mode, ...expectedExit }) => {
    census.useHostSupervisor = mode === 'scoped target exits' || mode === 'scoped supervisor is signalled';
    const owner = await createHarness();
    let daemon = owner;
    try {
      const first = await owner.spawnSession('heartbeat-retry-first');
      let target = first.record;
      if (mode === 'adopted') {
        daemon = await createHarness();
        target = {
          trackingKey: first.record.trackingKey, pid: first.record.pid, happySessionId: first.record.happySessionId,
          startedBy: 'daemon', processStartTimeMs: 1_000, processCommand: HOST_COMMAND,
          reattachedFromDiskMarker: true, spawnOptions: { directory: testHome },
        };
        daemon.tracked.set(target.trackingKey, target);
        expect(daemon.adoptReattached([target])).toBe(1);
      }
      // In the adopted case a fresh Add joins the same host as the reattached Session.
      const launchesBeforeSecond = census.hostLaunches;
      const second = await daemon.spawnSession('heartbeat-retry-second');
      expect(census.hostLaunches).toBe(launchesBeforeSecond);
      const cleanup = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('Resource release unavailable')).mockResolvedValue(undefined);
      daemon.spawnResourceCleanupByKey.set(target.trackingKey, cleanup);
      daemon.setExitObserver(observeHostedStartupExit(daemon));
      let hostMissing = false;
      let shuttingDown = false;
      const tick = captureHeartbeat(daemon, () => hostMissing, () => shuttingDown);
      expect(census.hostChildren.at(-1)?.pid).toBe(census.useHostSupervisor ? SUPERVISOR_PID : target.pid);
      await crashLatestHost(owner, {
        // Linux scope-exec relays SIGKILL of its target as numeric 128 + 9.
        childExit: mode === 'scoped target exits' ? { code: 137, signal: null } : undefined,
        beforeExit: async () => {
          hostMissing = true;
          await tick();
          if (mode !== 'adopted') {
            // Census saw the absent host before the launch notified Node.
            expect(daemon.exits).toEqual([]);
            expect([...daemon.tracked.keys()]).toEqual([target.trackingKey, second.record.trackingKey]);
          }
        },
      });
      const expectedTargetExit = expect.objectContaining({ trackingKey: target.trackingKey, ...expectedExit });
      await vi.waitFor(() => {
        expect(daemon.exits.map(({ exit }) => exit)).toEqual(expect.arrayContaining([
          expectedTargetExit, expect.objectContaining({ trackingKey: second.record.trackingKey, ...expectedExit }),
        ]));
      });
      await Promise.all([target.hostedSession!.observed, second.record.hostedSession!.observed]);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(daemon.tracked.get(target.trackingKey)).toBe(target);
      expect(daemon.tracked.has(second.record.trackingKey)).toBe(false);

      shuttingDown = true;
      await tick();
      expect(cleanup).toHaveBeenCalledTimes(1);
      shuttingDown = false;
      await tick();
      expect(daemon.tracked.size).toBe(0);
      expect(daemon.spawnResourceCleanupByKey.has(target.trackingKey)).toBe(false);
      expect(daemon.exits.filter(({ exit }) => exit.trackingKey === target.trackingKey).map(({ exit }) => exit))
        .toEqual([expectedTargetExit, expectedTargetExit]);
    } finally {
      owner.releaseAll();
      if (daemon !== owner) daemon.releaseAll();
    }
  });

  it('publishes the loss of an adopted host while retrying a prior command exit', { timeout: 120_000 }, async () => {
    const owner = await createHarness();
    try {
      const { record } = await owner.spawnSession('heartbeat-ended-before-host');
      const daemon = await createHarness();
      const tracked: TrackedSession = {
        trackingKey: record.trackingKey, pid: record.pid, happySessionId: record.happySessionId,
        startedBy: 'daemon', processStartTimeMs: 1_000, processCommand: HOST_COMMAND,
        reattachedFromDiskMarker: true, spawnOptions: { directory: testHome },
      };
      daemon.tracked.set(tracked.trackingKey, tracked);
      daemon.setExitObserver(observeHostedStartupExit(daemon));
      const cleanup = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('Resource release unavailable')).mockResolvedValue(undefined);
      daemon.spawnResourceCleanupByKey.set(tracked.trackingKey, cleanup);
      const existing = new Set(hostSockets);
      expect(daemon.adoptReattached([tracked])).toBe(1);
      await vi.waitFor(() => expect([...hostSockets].some(socket => !existing.has(socket) && socket.bytesWritten > 0)).toBe(true));
      owner.releaseAll();
      await tracked.hostedSession!.observed;
      const commandExit = expect.objectContaining({ trackingKey: tracked.trackingKey, reason: 'process-exited', code: 0, signal: null });
      expect(daemon.exits.map(({ exit }) => exit)).toEqual([commandExit]);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(daemon.tracked.get(tracked.trackingKey)).toBe(tracked);

      let hostMissing = false;
      const tick = captureHeartbeat(daemon, () => hostMissing);
      await crashLatestHost(owner, { beforeExit: async () => {
        hostMissing = true;
        await tick();
      } });
      expect(daemon.exits.map(({ exit }) => exit)).toEqual([commandExit, commandExit]);
      expect(daemon.tracked.has(tracked.trackingKey)).toBe(false);
      // The boundary's temporary ESRCH probe has been restored. The host owner
      // still knows that its old READY process is gone and cannot take new Adds.
      expect(daemon.sessionHost.isRunning?.()).toBe(false);
    } finally {
      owner.releaseAll();
    }
  });

  it('keeps a live hosted Session after its supervisor exits and observes physical exit by census', { timeout: 120_000 }, async () => {
    census.useHostSupervisor = true;
    const daemon = await createHarness();
    let hostMissing = false;
    const tick = captureHeartbeat(daemon, () => hostMissing);
    try {
      const { record } = await daemon.spawnSession('reparented-host-session');
      const child = census.hostChildren.at(-1)!;
      expect(child.pid).not.toBe(record.pid);
      child.signalCode = 'SIGKILL';
      child.emit('exit', null, 'SIGKILL');
      await tick();
      expect(daemon.sessionHost.isRunning?.()).toBe(true);
      expect(daemon.exits).toEqual([]);
      expect(daemon.tracked.get(record.trackingKey)).toBe(record);
      daemon.setExitObserver(observeHostedStartupExit(daemon));

      for (const socket of hostSockets) socket.destroy();
      const host = daemon.hosts.at(-1)!;
      host.process.emit('SIGTERM');
      await host.host.whenEnded;
      hostMissing = true;
      await tick();
      await vi.waitFor(() => expect(daemon.tracked.has(record.trackingKey)).toBe(false));
      expect(daemon.exits.map(({ exit }) => [exit.trackingKey, exit.signal])).toEqual([[record.trackingKey, null]]);
    } finally {
      daemon.releaseAll();
    }
  });

  it('says a Session ended before it reported when its host crashes during the start', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    harness.setExitObserver(observeHostedStartupExit(harness));
    const target = await startUnacknowledgedHostedSession(harness, 'host-crash-during-start');
    // The Agent's Session open is still pending, so the exit owner keeps the crash as the start's failure.
    target.record.agentRuntimeDaemonServiceAuthorityFilePath = join(testHome, 'authority.json');

    await crashLatestHost(harness);

    await expect(target.pending).resolves.toMatchObject({ type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
      errorDetail: { kind: 'launch_error', childExit: expect.anything() } });
    expect(harness.tracked.has(target.record.trackingKey)).toBe(false);
  });

  it('observes a host crash as each Session\'s unexpected exit and respawns them into ONE new host, adopting held Agents', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const a = await harness.spawnSession('session-a');
    const b = await harness.spawnSession('session-b');
    // A's runner holds an adoptable primary Agent (reported over the daemon control route); B holds none.
    const heldA = { role: 'primary' as const, socketPath: join(testHome, 'held-a.sock'), holderPid: 7101, agentPid: 7102 };
    a.record.heldAgentsV1 = [heldA];

    // The real exit owner, spare custody and respawn owner. The owner remainder (OS process ends)
    // and the holder probe (holder socket) are the boundaries.
    const remainderEnds: Array<Readonly<{ sessionId: string; spare: readonly number[] }>> = [];
    const ownerRemainder: OwnerRemainderPort = {
      capture: async () => undefined,
      captureTree: async () => undefined,
      observeEnd: async () => ({ status: 'complete', outcomes: [] }),
      end: async (owner, _capture, options) => {
        remainderEnds.push({ sessionId: owner.kind === 'session' ? owner.sessionId : '', spare: options?.spare ?? [] });
        return { status: 'complete', outcomes: [] };
      },
    };
    const spared = createSparedHeldAgentCustody({ ownerRemainder, endTurn: async () => {}, probe: async held => held.holderPid === heldA.holderPid });
    const respawned: Array<Promise<unknown>> = [];
    const respawn = createSessionRunnerRespawnManager({
      enabled: true, maxRestarts: 3, baseDelayMs: 0, maxDelayMs: 0, jitterMs: 0, random: () => 0,
      isSessionAlreadyRunning: () => false,
      // Model the daemon spawn adapter: read custody and pass the adopt token in the Session environment.
      spawnSession: (_options, predecessor) => {
        const heldAgent = spared.readAdoptableHeldAgent(predecessor.sessionId);
        const environment: Record<string, string> = heldAgent ? { [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify(heldAgent) } : {};
        const spawn = harness.spawnSession(predecessor.sessionId, environment).then(({ result }) => result);
        respawned.push(spawn);
        return spawn;
      },
      onRespawnSuccess: ({ sessionId }) => spared.handOver(sessionId,
        [...harness.tracked.values()].find(tracked => tracked.happySessionId === sessionId) ?? null),
      onRespawnTerminal: async ({ sessionId }) => { await spared.end(sessionId); },
      logDebug: () => {}, logWarn: () => {},
    });
    const exitOwner = createOnChildExited({
      trackedSessionsByKey: harness.tracked,
      ownerRemainder,
      spareHeldAgent: tracked => spared.spare(tracked),
      spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      onUnexpectedExit: (tracked, exit) => { respawn.handleUnexpectedExit(tracked, exit); },
    });
    harness.setExitObserver((pid, exit) => exitOwner(pid, exit));
    const launchesBeforeCrash = census.hostLaunches;
    const environmentsBeforeCrash = harness.hostedEnvironments.length;

    await crashLatestHost(harness);
    await Promise.all([a.record.hostedSession!.observed, b.record.hostedSession!.observed]);

    // Each hosted Session observed the host's death as its own unexpected exit.
    expect(harness.exits.map(({ exit }) => [exit.trackingKey, exit.signal])).toEqual(expect.arrayContaining([
      [a.record.trackingKey, 'SIGKILL'], [b.record.trackingKey, 'SIGKILL']]));
    // A's held Agent was spared by its Session's remainder end; B had nothing to spare.
    expect(remainderEnds).toEqual(expect.arrayContaining([
      { sessionId: 'session-a', spare: [heldA.holderPid] }, { sessionId: 'session-b', spare: [] }]));

    await vi.waitFor(() => { if (respawned.length < 2) throw new Error('respawns pending'); }, { timeout: 30_000 });
    const results = await Promise.all(respawned);
    expect(results).toEqual([expect.objectContaining({ type: 'success' }), expect.objectContaining({ type: 'success' })]);
    // ONE new host for both Sessions, no runner process.
    expect(census.hostLaunches - launchesBeforeCrash).toBe(1);
    expect(census.runnerLaunches).toBe(0);
    // A re-added with its adopt token; B through today's path (no token).
    const readded = harness.hostedEnvironments.slice(environmentsBeforeCrash);
    expect(readded.map(environment => environment[SESSION_HOLDER_ADOPT_ENV_KEY] ? JSON.parse(environment[SESSION_HOLDER_ADOPT_ENV_KEY]!).holderPid : null).sort())
      .toEqual([heldA.holderPid, null].sort());
    harness.releaseAll();
  });

  it.each([
    { layout: 'Windows standalone launcher', launcher: String.raw`C:\Users\alice\.happier\bin\happier.exe` },
    { layout: 'macOS current launcher', launcher: '/Users/alice/.happier/cli/current/happier' },
    { layout: 'macOS bin launcher', launcher: '/Users/alice/.happier/bin/happier' },
    { layout: 'npm with a pre-fix marker', launcher: null },
  ])('keeps a reopened Session on its current host across daemon restarts ($layout)', { timeout: 120_000 }, async ({ layout, launcher }) => {
    const npm = launcher === null;
    const sessionId = `reopened-${layout.split(' ').join('-')}`;
    const packageDist = join(testHome, 'node_modules', '@happier-dev', 'cli', 'package-dist');
    const entrypoint = join(packageDist, 'index.mjs');
    if (npm) {
      await mkdir(packageDist, { recursive: true });
      await writeFile(join(packageDist, '.build-manifest.json'), JSON.stringify({ fingerprint: 'a0f6b624c2d62dcb' }));
      await writeFile(join(packageDist, '..', 'package.json'),
        JSON.stringify({ name: '@happier-dev/cli', version: configuration.currentCliVersion }));
    }
    const command = launcher === null ? `node "${entrypoint}" session-host` : `${launcher} session-host`;
    const currentIdentity = resolveEntrypointIdentityFromLaunchSpec(launcher === null
      ? { runtime: 'node', filePath: process.execPath, args: [entrypoint] }
      : { runtime: 'bun', filePath: launcher, args: ['daemon', 'start-sync'] });
    const isCurrent = (tracked: TrackedSession) => resolveTrackedProcessVersionState(tracked, currentIdentity) !== 'stale';
    const fromMarker = async (trackingKey: SessionTrackingKey) => {
      const marker = await readSessionMarker(trackingKey);
      if (!marker) throw new Error('Expected the daemon to have saved the Session report');
      return buildTrackedSessionFromMarker({ marker, startedByFallback: 'daemon', reattachedFromDiskMarker: true,
        spawnOptions: { directory: testHome } });
    };
    const adopt = async (daemon: Awaited<ReturnType<typeof createHarness>>, tracked: TrackedSession) => {
      const observedByDaemon = Promise.withResolvers<void>();
      daemon.tracked.set(tracked.trackingKey, tracked);
      expect(daemon.adoptReattached([tracked], isCurrent, observedByDaemon.resolve)).toBe(1);
      // Reconciliation reads lifecycle only after the actual host watcher is admitted.
      await observedByDaemon.promise;
    };

    let stored = createTestMetadata({ startedBy: 'daemon', hostPid: process.pid, path: testHome,
      happyHomeDir: testHome, version: '0.2.29' });
    const readyToReport = Promise.withResolvers<void>();
    const initialized = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const reportReopenedSession: NonNullable<Parameters<typeof startSessionHost>[0]['runSessionCommand']> = async () => {
      bindHostedSessionLiveWork(async () => ({ session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', settledAt: 1 }));
      if (sessionProcessEnvironment().HAPPIER_TEST_REOPEN_SESSION !== '1') {
        await finish.promise;
        return;
      }
      try {
        await readyToReport.promise;
        const state = { controlledByUser: false };
        const session = {
          sessionId,
          ensureMetadataSnapshot: async () => stored,
          getMetadataSnapshot: () => stored,
          canWriteOwnerMetadata: () => true,
          updateMetadata: async (update: (current: Metadata) => Metadata) => { stored = update(stored); },
          close: async () => undefined,
        } as unknown as ApiSessionClient;
        const result = await initializeBackendRunSession({
          api: { sessionSyncClient: () => session },
          existingSessionId: sessionId,
          sessionAttachSecret: { encryptionMode: 'plain', snapshot: {
            metadata: stored, metadataVersion: 1, agentState: state, agentStateVersion: 1,
          } },
          metadata: createTestMetadata({ startedBy: 'daemon', hostPid: process.pid, path: testHome,
            version: configuration.currentCliVersion }),
          state, uiLogPrefix: '[reopen]', requireDaemonAckOnAttach: true,
          startupMetadataOverrides: { permissionModeOverride: null },
        }, {
          reportSessionToDaemonIfRunningFn: report => reportSessionToDaemonIfRunning(report, {
            notifyDaemonSessionStartedFn: async (id, metadata, options) => {
              const trackingKey = parseSessionTrackingKey(options?.trackingKey);
              if (!trackingKey) throw new Error('The hosted runner did not send its tracking key');
              await running.report(id, metadata, undefined, options?.sessionCreationOutcome, trackingKey);
              await running.tracked.get(trackingKey)?.reportMarkerCustody?.pending;
              return { status: 'ok' };
            },
          }),
        });
        expect(result.attachedToExistingSession).toBe(true);
        initialized.resolve();
      } catch (error) {
        initialized.reject(error);
      }
      await finish.promise;
    };
    const running = await createHarness(undefined, undefined, reportReopenedSession, {}, command);
    try {
      if (npm) {
        // The old host has handed this Session over. Its last report carried the birth version
        // even though it ran the installed npm payload. The test below exercises host exit.
        const trackingKey = mintSessionTrackingKey();
        await writeSessionMarker({ trackingKey, happySessionId: sessionId, pid: process.pid,
          startedBy: 'daemon', cwd: testHome, processCommand: command, processStartTimeMs: 1_000, metadata: stored });
        expect(resolveTrackedProcessVersionState(await fromMarker(trackingKey), currentIdentity)).toBe('stale');
      } else {
        await running.spawnSession('already-on-current-host');
      }
      const launchCount = census.hostLaunches;
      const { pending, record } = await startUnacknowledgedHostedSession(running, sessionId, { HAPPIER_TEST_REOPEN_SESSION: '1' });
      readyToReport.resolve();
      await Promise.all([
        pending.then(result => expect(result).toMatchObject({ type: 'success', sessionId })),
        initialized.promise,
      ]);
      expect(census.hostLaunches - launchCount).toBe(npm ? 1 : 0);
      const runningHost = running.hosts[0]!;
      expect(stored.version).toBe('0.2.29');
      const launchesBeforeRestart = census.hostLaunches;
      for (let restart = 0; restart < 2; restart += 1) {
        const reattached = await fromMarker(record.trackingKey);
        expect(reattached.happySessionMetadataFromLocalWebhook?.version).toBe(configuration.currentCliVersion);
        expect(resolveTrackedProcessVersionState(reattached, currentIdentity)).toBe(npm ? 'current' : 'unknown');
        for (const socket of hostSockets) socket.destroy();
        const restarted = await createHarness();
        await adopt(restarted, reattached);
        expect(restarted.sessionHost.isCurrentHostProcess?.(process.pid)).toBe(true);
        expect(runningHost.exit).not.toHaveBeenCalled();
      }
      expect(census.hostLaunches).toBe(launchesBeforeRestart);
    } finally {
      readyToReport.resolve();
      finish.resolve();
    }
  });

  it('hands a stale npm host\'s live Sessions to a current host: the old host exits and each Session takes the adopt path', { timeout: 120_000 }, async () => {
    const finished = Promise.withResolvers<void>();
    const first = await createHarness(undefined, undefined, async () => {
      bindHostedSessionLiveWork(async () => ({ session: 'settled', input: 'settled', agents: 'settled', attention: 'settled',
        settledAt: 1, needsHandover: true }));
      await finished.promise;
    });
    const a = await first.spawnSession('session-a');
    const b = await first.spawnSession('session-b');
    const oldHost = first.hosts.at(-1)!;
    const launchesBeforeUpdate = census.hostLaunches;

    // Both command lines resolve to the same installed manifest after npm replaces the old CLI.
    const packageDist = join(testHome, 'node_modules', '@happier-dev', 'cli', 'package-dist');
    await mkdir(packageDist, { recursive: true });
    await writeFile(join(packageDist, '.build-manifest.json'), JSON.stringify({ fingerprint: 'a0f6b624c2d62dcb' }));
    await writeFile(join(packageDist, '..', 'package.json'), JSON.stringify({ name: '@happier-dev/cli', version: '0.3.1' }));
    const entrypoint = join(packageDist, 'index.mjs');
    const installed = resolveEntrypointIdentityFromLaunchSpec({ runtime: 'node', filePath: process.execPath, args: [entrypoint] });
    for (const socket of hostSockets) socket.destroy();
    const updated = await createHarness();
    const reattached = [a.record, b.record].map(record => ({
      trackingKey: record.trackingKey, pid: record.pid, happySessionId: record.happySessionId,
      startedBy: 'daemon' as const, processStartTimeMs: 1_000, processCommand: `node "${entrypoint}" session-host`,
      reattachedFromDiskMarker: true, spawnOptions: { directory: testHome },
      happySessionMetadataFromLocalWebhook: createTestMetadata({ version: '0.3.0' }),
    }) as TrackedSession);
    for (const session of reattached) updated.tracked.set(session.trackingKey, session);
    expect(resolveTrackedProcessVersionState({
      ...reattached[0]!, happySessionMetadataFromLocalWebhook: createTestMetadata({ version: '0.3.1' }),
    }, installed)).toBe('current');
    expect(updated.adoptReattached(reattached, session => resolveTrackedProcessVersionState(session, installed) !== 'stale')).toBe(2);
    expect(updated.sessionHost.isCurrentHostProcess?.(process.pid)).toBe(false);

    // The old host stops admitting and exits without ending its Sessions; each Session's end is an
    // unexpected exit (the crash path: spare held Agents, respawn into the current host, adopt).
    await vi.waitFor(() => expect(oldHost.exit).toHaveBeenCalledWith(SESSION_HOST_HANDOVER_EXIT_CODE), { timeout: 20_000 });
    const kill = process.kill.bind(process);
    const processPresence = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === process.pid && signal === 0) throw Object.assign(new Error('Host process no longer exists'), { code: 'ESRCH' });
      return kill(pid, signal);
    });
    try {
      await vi.waitFor(() => expect(updated.exits.map(({ exit }) => [exit.trackingKey, exit.reason]).sort())
        .toEqual(reattached.map(session => [session.trackingKey, 'process-missing']).sort()));
      await Promise.all(reattached.map(session => session.hostedSession!.observed));
    } finally {
      processPresence.mockRestore();
    }

    // A new Session starts a current host (the stale one is never reused).
    const c = await updated.spawnSession('session-c');
    expect(c.result).toMatchObject({ type: 'success', sessionId: 'session-c' });
    expect(census.hostLaunches - launchesBeforeUpdate).toBe(1);
    finished.resolve();
    first.releaseAll();
    updated.releaseAll();
  });

  it.each([
    { update: 'Windows standalone update', launcher: String.raw`C:\Users\alice\.happier\bin\happier.exe` },
    { update: 'macOS current launcher update', launcher: '/Users/alice/.happier/cli/current/happier' },
    { update: 'macOS bin launcher update', launcher: '/Users/alice/.happier/bin/happier' },
    { update: 'direct source cut', launcher: null },
  ])('keeps a running answer on the old host and starts a fresh host after a $update and another daemon restart', { timeout: 120_000 }, async ({ launcher }) => {
    // The Agent has no holder that a newer host could adopt: ending the host would cut its answer.
    let answering = true;
    const handoverRead = Promise.withResolvers<void>();
    let workChanged: () => void = () => {};
    const answered = Promise.withResolvers<void>();
    const first = await createHarness(undefined, undefined, async () => {
      bindHostedSessionStop(async () => { answered.resolve(); });
      const work = bindHostedSessionLiveWork(async options => {
        if (options?.forHandover) handoverRead.resolve();
        return { session: answering ? 'active' : 'settled', input: 'settled',
          agents: 'settled', attention: 'settled', ...(answering ? {} : { settledAt: 1 }) };
      });
      workChanged = work.changed;
      await answered.promise;
    });
    const a = await first.spawnSession('session-a');
    const oldHost = first.hosts.at(-1)!;
    const oldHostExited = once(census.hostChildren.at(-1)!, 'exit');
    const launchesBeforeUpdate = census.hostLaunches;

    for (const socket of hostSockets) socket.destroy();
    const updated = await createHarness(undefined, undefined, undefined, !launcher
      ? { HAPPIER_SOURCE_RUNTIME_LOADED_FILES: join(testHome, 'loaded.txt') } : {});
    const source = resolvePath(__dirname, '../../index.ts');
    const processCommand = launcher ? `"${launcher}" session-host` : `bun "${source}" session-host`;
    const currentIdentity = resolveEntrypointIdentityFromLaunchSpec(launcher
      ? { runtime: 'bun', filePath: launcher, args: ['daemon', 'start-sync'] }
      : { runtime: 'bun', filePath: source, args: ['daemon', 'start-sync'] });
    const trackingKey = a.record.trackingKey;
    await writeSessionMarker({
      trackingKey, happySessionId: 'session-a', pid: a.record.pid, startedBy: 'daemon', cwd: testHome,
      processStartTimeMs: 1_000, processCommand,
      metadata: createTestMetadata({ version: launcher ? '0.2.29' : configuration.currentCliVersion }),
    });
    const reattach = async (daemon: Awaited<ReturnType<typeof createHarness>>) => {
      const marker = await readSessionMarker(trackingKey);
      if (!marker) throw new Error('Expected the daemon to have saved the running Session');
      const tracked = buildTrackedSessionFromMarker({ marker, startedByFallback: 'daemon', reattachedFromDiskMarker: true,
        spawnOptions: { directory: testHome } });
      const watched = Promise.withResolvers<void>();
      daemon.tracked.set(tracked.trackingKey, tracked);
      expect(daemon.adoptReattached([tracked], session =>
        resolveTrackedProcessVersionState(session, currentIdentity) !== 'stale', watched.resolve)).toBe(1);
      await watched.promise;
      return tracked;
    };

    // An installed update changes the reported version. A direct-source cut can leave
    // both the package version and the launch path unchanged.
    const reattached = await reattach(updated);
    expect(resolveSessionRunnerRuntimeState({
      sessionId: 'session-a', tracked: reattached, currentIdentity,
    }).versionState).toBe(launcher ? 'stale' : 'unknown');
    expect(updated.sessionHost.isCurrentHostProcess?.(process.pid)).toBe(false);

    // Asked to hand over, the host reads its Sessions' work (this daemon asks for no live work itself).
    await handoverRead.promise;
    const admission = holdLocalSessionHost({ hostPid: process.pid });
    expect(await admission.held).toBe(true);
    admission.release();
    expect(oldHost.exit).not.toHaveBeenCalled();
    expect(updated.exits).toEqual([]);
    // It still answers, but no new Session joins it: the next one starts its own host.
    expect(updated.sessionHost.isRunning?.()).toBe(false);
    expect(updated.sessionHost.isCurrentHostProcess?.(process.pid)).toBe(false);

    for (const socket of hostSockets) socket.destroy();
    // The next daemon can start without the optional source loaded-files trace.
    const restarted = await createHarness(undefined, undefined, undefined, { HAPPIER_SOURCE_RUNTIME_LOADED_FILES: undefined });
    const observed = await reattach(restarted);
    expect(await readLocalSessionHostLiveWork({ hostPid: observed.pid, trackingKey })).toMatchObject({ session: 'active' });

    const requestedNewHost = Promise.withResolvers<void>();
    const startHost = census.startHost!;
    census.startHost = async () => {
      requestedNewHost.resolve();
      // The process fixture can serve only one host endpoint at a time.
      await oldHost.host.whenEnded;
      return await startHost();
    };
    const newSession = restarted.spawnSession('session-b');
    await Promise.race([
      requestedNewHost.promise,
      newSession.then(() => { throw new Error('The old Session host took the new start'); }),
    ]);
    expect(first.hostedLaunches).toHaveLength(1);
    expect(oldHost.exit).not.toHaveBeenCalled();
    expect(restarted.exits).toEqual([]);

    answering = false;
    workChanged();
    await expect(oldHostExited).resolves.toEqual([SESSION_HOST_HANDOVER_EXIT_CODE, null]);
    await observed.hostedSession!.observed;
    expect(restarted.exits.map(({ exit }) => [exit.trackingKey, exit.reason])).toContainEqual([trackingKey, 'process-exited']);
    expect((await newSession).result).toMatchObject({ type: 'success', sessionId: 'session-b' });
    expect(restarted.hostedLaunches).toHaveLength(1);
    expect(census.hostLaunches - launchesBeforeUpdate).toBe(1);
    answered.resolve();
    first.releaseAll();
    updated.releaseAll();
    restarted.releaseAll();
  });

  describe('a host whose hand-over hangs after it gave up its endpoint', () => {
    const settled = { session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', settledAt: 1,
      needsHandover: true } as const;
    async function reattachToHostThatCannotSave() {
      endedHostProcesses.length = 0;
      const turns = Promise.withResolvers<void>();
      const first = await createHarness(undefined, undefined, async () => {
        // A transcript write that never answers.
        onHostedSessionHandover(() => new Promise<void>(() => {}));
        bindHostedSessionLiveWork(async () => settled);
        await turns.promise;
      });
      const spawned = [await first.spawnSession('session-a'), await first.spawnSession('session-b')];
      for (const socket of hostSockets) socket.destroy();
      const restarted = await createHarness();
      const reattached = spawned.map(({ record }) => ({ trackingKey: record.trackingKey, pid: record.pid,
        happySessionId: record.happySessionId, startedBy: 'daemon' as const, processStartTimeMs: 1_000,
        processCommand: HOST_COMMAND, reattachedFromDiskMarker: true, spawnOptions: { directory: testHome } }) as TrackedSession);
      for (const session of reattached) restarted.tracked.set(session.trackingKey, session);
      return { oldHost: first.hosts.at(-1)!, restarted, a: reattached[0]!, b: reattached[1]!,
        release: () => turns.resolve() };
    }
    const exactHostEnd = expect.objectContaining({ targets: [{ pid: process.pid, start: { startTimeMs: 1_000 } }], tree: false });

    it('is ended by a person\'s Stop, and its other Session takes the crash path', { timeout: 120_000 }, async () => {
      const { oldHost, restarted, a, b, release } = await reattachToHostThatCannotSave();
      restarted.setExitObserver(observeHostedStartupExit(restarted));
      expect(restarted.adoptReattached([a, b])).toBe(2);
      // Both Sessions are observed through the endpoint before the host gives it up.
      const admission = holdLocalSessionHost({ hostPid: process.pid });
      expect(await admission.held).toBe(true);
      admission.release();
      expect(oldHost.host.handOver()).toBe(true);
      await vi.waitFor(() => expect(hasLocalSessionHostEndpoint(process.pid)).toBe(false), { timeout: 20_000 });

      const stop = createStopSession({ trackedSessionsByKey: restarted.tracked, onChildExited: restarted.onChildExited,
        waitForTrackedRunnersExit: async () => true });
      await expect(stop('session-a')).resolves.toEqual({ status: 'stopped' });
      expect(endedHostProcesses).toEqual([exactHostEnd]);
      expect(a.stopRequestedAtMs).toEqual(expect.any(Number));
      await b.hostedSession!.observed;
      expect(b.stopRequestedAtMs).toBeUndefined();
      expect(restarted.exits.map(({ exit }) => [exit.trackingKey, exit.reason]).sort())
        .toEqual([a, b].map(session => [session.trackingKey, 'process-missing']).sort());
      release();
    });

    it.each([
      ['asked by this daemon', false],
      ['asked before this daemon started', true],
    ] as const)('is ended without a person when it was %s, so its Sessions go on in a current host', { timeout: 120_000 }, async (_label, before) => {
      const { oldHost, restarted, a, b, release } = await reattachToHostThatCannotSave();
      if (before) {
        expect(oldHost.host.handOver()).toBe(true);
        await vi.waitFor(async () => expect(await holdLocalSessionHost({ hostPid: process.pid }).held).toBe(false), { timeout: 20_000 });
      }
      expect(restarted.adoptReattached([a, b], () => false)).toBe(2);
      await vi.waitFor(() => expect(restarted.exits.map(({ exit }) => [exit.trackingKey, exit.reason]).sort())
        .toEqual([a, b].map(session => [session.trackingKey, 'process-missing']).sort()), { timeout: 20_000 });
      expect(endedHostProcesses).toEqual([exactHostEnd]);
      release();
    });
  });

  it('gives a restarted daemon each re-adopted Session\'s current live work once, without a runner push', { timeout: 120_000 }, async () => {
    const first = await createHarness();
    const a = await first.spawnSession('session-a');
    for (const socket of hostSockets) socket.destroy();
    const restarted = await createHarness();
    const reattached = { trackingKey: a.record.trackingKey, pid: a.record.pid, happySessionId: a.record.happySessionId,
      startedBy: 'daemon' as const, processStartTimeMs: 1_000, processCommand: HOST_COMMAND,
      reattachedFromDiskMarker: true, spawnOptions: { directory: testHome } } as TrackedSession;
    restarted.tracked.set(reattached.trackingKey, reattached);
    const observed: Array<[string, unknown]> = [];
    expect(restarted.sessionHost.adoptReattachedSessions({
      trackedSessions: [reattached], observeExit: restarted.onChildExited,
      readPersistedLifecycle: async () => ({ metadata: {}, archivedAt: null }),
      stopReattachedSession: async () => { throw new Error('Nothing recorded offline'); },
      observeLiveWork: (tracked, liveWork) => { observed.push([tracked.trackingKey, liveWork]); },
    })).toBe(1);
    await vi.waitFor(() => expect(observed).toEqual([[reattached.trackingKey,
      { session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', settledAt: 1 }]]));
    first.releaseAll();
    restarted.releaseAll();
    await reattached.hostedSession!.observed;
  });

  it('ends a Session its person stopped before a host that is no longer current hands the others over', { timeout: 120_000 }, async () => {
    const finish = Promise.withResolvers<void>();
    const first = await createHarness(undefined, undefined, async () => {
      const ended = Promise.withResolvers<void>();
      bindHostedSessionStop(async () => { ended.resolve(); });
      bindHostedSessionLiveWork(async () => ({ session: 'settled', input: 'settled', agents: 'settled', attention: 'settled',
        settledAt: 1, needsHandover: true }));
      await Promise.race([ended.promise, finish.promise]);
    });
    const stopped = await first.spawnSession('session-stopped');
    const running = await first.spawnSession('session-running');
    const oldHost = first.hosts.at(-1)!;
    for (const socket of hostSockets) socket.destroy();
    const updated = await createHarness();
    const [a, b] = [stopped.record, running.record].map(record => ({
      trackingKey: record.trackingKey, pid: record.pid, happySessionId: record.happySessionId,
      startedBy: 'daemon' as const, processStartTimeMs: 1_000, processCommand: HOST_COMMAND,
      reattachedFromDiskMarker: true, spawnOptions: { directory: testHome },
    }) as TrackedSession);
    for (const session of [a!, b!]) updated.tracked.set(session.trackingKey, session);
    const exitsBeforeStop: number[] = [];
    expect(updated.sessionHost.adoptReattachedSessions({
      trackedSessions: [a!, b!], observeExit: updated.onChildExited, isCurrentHost: () => false,
      readPersistedLifecycle: async sessionId => ({ archivedAt: null, metadata: sessionId === 'session-stopped'
        ? { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'offline-stop', requestedAtMs: 2 } } : {} }),
      stopReattachedSession: async (_sessionId, tracked) => {
        exitsBeforeStop.push(oldHost.exit.mock.calls.length);
        await tracked.hostedSession!.end();
        await tracked.hostedSession!.waitForCommandEnd();
      },
    })).toBe(2);
    await vi.waitFor(() => expect(oldHost.exit).toHaveBeenCalledWith(SESSION_HOST_HANDOVER_EXIT_CODE), { timeout: 20_000 });
    b!.hostedSession!.reportHostMissing();
    await Promise.all([a!.hostedSession!.observed, b!.hostedSession!.observed]);
    // Only the running one is lost with its host and so opened again; the stopped one ended by its Stop.
    expect(exitsBeforeStop).toEqual([0]);
    expect(updated.exits.map(({ exit }) => [exit.trackingKey, exit.reason, exit.sessionHostHandover]))
      .toEqual([[a!.trackingKey, 'process-exited', undefined], [b!.trackingKey, 'process-missing', true]]);
    finish.resolve();
    first.releaseAll();
    updated.releaseAll();
  });

  it('applies offline Archive and Stop on re-adoption while reusing the host for other Sessions', { timeout: 120_000 }, async () => {
    const runnerStops = new Map<string, boolean>();
    const releaseRemaining = Promise.withResolvers<void>();
    onTestFinished(() => { releaseRemaining.resolve(); });
    const first = await createHarness(undefined, undefined, async () => {
      const sessionId = sessionProcessEnvironment().HAPPIER_TEST_REATTACHED_SESSION_ID;
      const termination = registerRunnerTerminationHandlers({
        process, exit: () => { throw new Error('Hosted Stop must leave the host running'); }, sessionExitReport: null,
        onTerminate: event => {
          if (sessionId) runnerStops.set(sessionId, event.kind === 'signal' && event.stoppedByPerson === true);
        },
      });
      try {
        await Promise.race([termination.whenTerminated, releaseRemaining.promise]);
      } finally {
        termination.dispose();
      }
    });
    const a = await first.spawnSession('session-a', { HAPPIER_TEST_REATTACHED_SESSION_ID: 'session-a' });
    const b = await first.spawnSession('session-b', { HAPPIER_TEST_REATTACHED_SESSION_ID: 'session-b' });
    const c = await first.spawnSession('session-c');
    const launchesBeforeRestart = census.hostLaunches;
    const liveHost = first.hosts.at(-1)!;

    // Daemon restart: the previous daemon's host connections are gone; the new daemon rebuilds its
    // tracked Sessions from the markers (pid, birth and command identity of the host process).
    for (const socket of hostSockets) socket.destroy();
    const restarted = await createHarness();
    const reattached = [a.record, b.record, c.record].map(record => ({
      trackingKey: record.trackingKey, pid: record.pid, happySessionId: record.happySessionId,
      startedBy: 'daemon' as const, processStartTimeMs: 1_000, processCommand: HOST_COMMAND,
      reattachedFromDiskMarker: true, spawnOptions: { directory: testHome },
    }) as TrackedSession);
    for (const session of reattached) restarted.tracked.set(session.trackingKey, session);

    restarted.setExitObserver(createOnChildExited({ trackedSessionsByKey: restarted.tracked,
      spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: readInactiveExitMachine }));
    const stop = createStopSession({ trackedSessionsByKey: restarted.tracked,
      waitForTrackedRunnersExit: ({ runners }) => waitForTrackedRunnerProcessesExit({
        runners, timeoutMs: 0, pollIntervalMs: 0 }),
    });
    const stopOutcomes = new Map<string, Awaited<ReturnType<typeof stop>>>();
    const adoption = {
      trackedSessions: reattached,
      observeExit: restarted.onChildExited,
      readPersistedLifecycle: async (sessionId: string) => ({
        metadata: sessionId === 'session-b'
          ? { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'offline-stop', requestedAtMs: 2 } }
          : {},
        archivedAt: sessionId === 'session-a' ? 1 : null,
      }),
      stopReattachedSession: async (sessionId: string, tracked: TrackedSession, stoppedByPerson?: boolean) => {
        const result = await stop(sessionId, { ...(stoppedByPerson ? { stoppedByPerson: true } : {}), expectedTrackedRunner: {
          tracked, sessionRunnerPid: tracked.sessionRunnerPid,
          processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash,
        } });
        stopOutcomes.set(sessionId, result);
      },
    };
    expect(restarted.sessionHost.adoptReattachedSessions(adoption)).toBe(3);
    const [ra, rb, rc] = reattached;
    await vi.waitFor(() => {
      expect(stopOutcomes.get('session-a')).toEqual({ status: 'stopped' });
      expect(stopOutcomes.get('session-b')).toEqual({ status: 'stopped' });
    });
    expect(runnerStops.get('session-a')).toBe(false);
    expect(runnerStops.get('session-b')).toBe(true);
    expect(restarted.exits.map(({ exit }) => exit.trackingKey).sort()).toEqual([ra!.trackingKey, rb!.trackingKey].sort());
    expect(restarted.tracked.has(ra!.trackingKey)).toBe(false);
    expect(restarted.tracked.has(rb!.trackingKey)).toBe(false);
    expect(liveHost.host.watchSession(rc!.trackingKey)).not.toBeNull();
    expect(liveHost.exit).not.toHaveBeenCalled();

    // A new Session joins the reattached host: no host launch.
    const d = await restarted.spawnSession('session-d');
    expect(d.result).toMatchObject({ type: 'success', sessionId: 'session-d' });
    expect(census.hostLaunches).toBe(launchesBeforeRestart);

    releaseRemaining.resolve();
    restarted.releaseAll();
    await Promise.all([rc!.hostedSession!.observed, d.record.hostedSession!.observed]);
    expect(restarted.exits.map(({ exit }) => exit.trackingKey).sort())
      .toEqual([ra!.trackingKey, rb!.trackingKey, rc!.trackingKey, d.record.trackingKey].sort());
  });

  it('records cold and warm starts by tracking key on the same host PID', { timeout: 120_000 }, async () => {
    const record = vi.spyOn(logger, 'infoFile');
    const harness = await createHarness();
    try {
      const first = await harness.spawnSession('cold-mode');
      const second = await harness.spawnSession('warm-mode');
      expect(first.record.pid).toBe(second.record.pid);
      expect(first.record.trackingKey).not.toBe(second.record.trackingKey);
      expect(record.mock.calls.filter(([, fields]) => (fields as { phase?: string })?.phase === 'runner_process_start'))
        .toEqual([
          [expect.any(String), expect.objectContaining({ status: 'completed', launchMode: 'cold_host', trackingKey: first.record.trackingKey })],
          [expect.any(String), expect.objectContaining({ status: 'completed', launchMode: 'warm_host', trackingKey: second.record.trackingKey })],
        ]);
      expect(record.mock.calls.filter(([, fields]) => (fields as { phase?: string })?.phase === 'runner_wait_for_webhook')
        .map(([, fields]) => fields)).toEqual([
          expect.objectContaining({ status: 'completed', trackingKey: first.record.trackingKey }),
          expect.objectContaining({ status: 'completed', trackingKey: second.record.trackingKey }),
        ]);
    } finally {
      harness.releaseAll();
      record.mockRestore();
    }
  });

  it('reuses the idle host for Start and retires it on daemon stop', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const add = (trackingKey: string) => harness.sessionHost.addSession({
      trackingKey, argv: ['codex'], env: {}, cwd: testHome,
    });
    const first = await add('warm-host-first');
    expect(first).toMatchObject({ status: 'added' });
    if (first.status !== 'added') throw new Error('Expected the first Session to be admitted');
    harness.releaseAll();
    await first.session.ended;

    const launchesAtStart = census.hostLaunches;
    const second = await add('warm-host-second');
    expect(second).toMatchObject({ status: 'added' });
    if (second.status !== 'added') throw new Error('Expected the second Session to be admitted');
    expect(second.session.hostPid).toBe(first.session.hostPid);
    expect(census.hostLaunches - launchesAtStart).toBe(0);
    // Plain daemon stop preserves an active Session for reattachment.
    await harness.sessionHost.stopIdleHost();
    expect(harness.hosts[0]!.host.watchSession('warm-host-second')).not.toBeNull();

    harness.releaseAll();
    await second.session.ended;
    expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();
    await harness.sessionHost.stopIdleHost();
    expect(harness.hosts[0]!.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(census.hostLaunches - launchesAtStart).toBe(0);
  });

  it.each([false, true])('starts cold after an idle runner module fails to load (still broken: %s)', async stillBroken => {
    const directory = await mkdtemp(join(testHome, 'runner-import-'));
    const dependency = join(directory, 'runner.mjs');
    await writeFile(dependency, 'export const oldRunner = 1;\n');
    // Use Node's loader for the temporary fixture: Vite's transformed imports do not enforce ESM linkage.
    const importFixture = compileFunction('return import(url)', ['url'], {
      importModuleDynamically: vmConstants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    }) as (url: string) => Promise<unknown>;
    const warmed = Promise.withResolvers<unknown>();
    const commanded = Promise.withResolvers<number>();
    const loadRunner = async (hostIndex: number, phase: 'preload' | 'command') => {
      // The simulated processes have separate module graphs. Within each one, preload and the
      // command import the same entry.
      const entry = join(directory, `host-${hostIndex}.mjs`);
      await writeFile(entry, `import { runner } from './runner.mjs?host=${hostIndex}'; export { runner };\n`);
      if (phase === 'command') commanded.resolve(hostIndex);
      try {
        const module = await importFixture(pathToFileURL(entry).href);
        if (phase === 'preload') warmed.resolve(null);
        return module;
      } catch (error) {
        if (phase === 'preload') warmed.resolve(error);
        throw error;
      }
    };
    const harness = await createHarness(undefined, undefined, undefined, undefined, undefined, undefined, { runner: loadRunner });
    harness.setExitObserver(observeHostedStartupExit(harness));
    const launchesBefore = census.hostLaunches;
    const preloadsBefore = census.runnerPreloads;
    try {
      await harness.sessionHost.setIdleWarmth(true);
      await expect(warmed.promise).resolves.toMatchObject({
        name: 'SyntaxError', message: expect.stringContaining("does not provide an export named 'runner'"),
      });
      // The incident's Start arrived after the failed preload had already settled.
      await harness.hosts[0]!.host.whenEnded;
      expect(harness.hosts[0]!.exit).toHaveBeenCalledExactlyOnceWith(0);
      expect(census.hostLaunches - launchesBefore).toBe(1);
      expect(census.runnerPreloads - preloadsBefore).toBe(1);
      if (!stillBroken) await writeFile(dependency, 'export const runner = 1;\n');

      if (stillBroken) {
        await expect(harness.startSpawn()).resolves.toMatchObject({
          type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK,
        });
        expect(harness.exits.at(-1)?.exit).toMatchObject({ code: 1, reason: 'process-exited-before-webhook' });
      } else {
        await expect(harness.spawnSession('after-runner-import-failure')).resolves.toMatchObject({
          result: { type: 'success', sessionId: 'after-runner-import-failure' },
        });
      }
      await expect(commanded.promise).resolves.toBe(1);
    } finally {
      await harness.sessionHost.setIdleWarmth(false);
      harness.releaseAll();
    }
  });

  it('warms a single idle host, replaces it after the last Session ends, and retires it when disabled', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const preloads = census.runnerPreloads;
    await harness.sessionHost.setIdleWarmth(true, () => false);
    expect(harness.hosts).toHaveLength(0);
    await harness.sessionHost.setIdleWarmth(true);
    await vi.waitFor(() => expect(census.runnerPreloads - preloads).toBe(1));
    const first = harness.hosts[0]!;
    await vi.waitFor(async () => {
      expect(await harness.sessionHost.readIdleHost(new AbortController().signal)).toBeDefined();
    });
    const add = (trackingKey: string) => harness.sessionHost.addSession({
      trackingKey, argv: ['codex'], env: {}, cwd: testHome,
    });
    const a = await add('warm-a');
    const b = await add('warm-b');
    if (a.status !== 'added' || b.status !== 'added') throw new Error('Expected both Sessions to be admitted');
    expect(harness.hosts).toEqual([first]);
    expect(await a.session.end()).toEqual({ status: 'termination_requested' });
    await a.session.ended;
    expect(first.host.watchSession('warm-b')).not.toBeNull();
    expect(first.exit).not.toHaveBeenCalled();

    await harness.sessionHost.setIdleWarmth(false);
    expect(first.host.watchSession('warm-b')).not.toBeNull();
    await harness.sessionHost.setIdleWarmth(true);
    await b.session.end();
    await b.session.ended;
    await vi.waitFor(() => {
      expect(harness.hosts).toHaveLength(2);
      expect(census.runnerPreloads - preloads).toBe(2);
    }, { timeout: 60_000 });
    expect(first.exit).toHaveBeenCalledExactlyOnceWith(0);

    await harness.sessionHost.setIdleWarmth(false);
    expect(harness.hosts[1]!.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(harness.hosts).toHaveLength(2);
  });

  it.each(['missing', 'unreadable'])('warms only the runner with a %s terminal start marker', async state => {
    if (state === 'unreadable') await mkdir(terminalStartMarker(), { recursive: true });
    const harness = await createHarness();
    const { runnerPreloads, runtimePreloads, typedCommandPreloads } = census;
    try {
      await harness.sessionHost.setIdleWarmth(true);
      await vi.waitFor(() => expect(census.runnerPreloads - runnerPreloads).toBe(1));
      expect(census.runtimePreloads - runtimePreloads).toBe(0);
      expect(census.typedCommandPreloads - typedCommandPreloads).toBe(0);

      const intent = new AbortController();
      const held = harness.sessionHost.prestart(intent.signal);
      try {
        await vi.waitFor(() => expect(census.runtimePreloads - runtimePreloads).toBe(1));
        expect(census.typedCommandPreloads - typedCommandPreloads).toBe(0);
      } finally {
        intent.abort();
        await held;
      }
    } finally {
      await harness.sessionHost.setIdleWarmth(false);
    }
  }, 120_000);

  it('rechecks Guard retirement against an active New Session hold and a newly admitted Session', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const intent = new AbortController();
    const preloadsBefore = census.runnerPreloads;
    const held = harness.sessionHost.prestart(intent.signal);
    const signal = new AbortController().signal;
    try {
      await vi.waitFor(() => expect(census.runnerPreloads - preloadsBefore).toBe(1), { timeout: 60_000 });
      expect(await harness.sessionHost.readIdleHost(signal)).toBeUndefined();
      intent.abort();
      await held;
      const idle = await vi.waitFor(async () => {
        const idle = await harness.sessionHost.readIdleHost(signal);
        expect(idle).toBeDefined();
        return idle!;
      }, { timeout: 60_000 });

      const added = await harness.sessionHost.addSession({ trackingKey: 'guard-protected',
        argv: ['codex'], env: {}, cwd: testHome });
      if (added.status !== 'added') throw new Error('Expected a running hosted Session');
      expect(added.session.hostPid).toBe(idle.pid);
      expect(await harness.sessionHost.readIdleHost(signal)).toBeUndefined();
      expect(await idle.stop(signal)).toBe(false);
      expect(harness.hosts[0]!.host.watchSession('guard-protected')).not.toBeNull();
      expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();

      harness.releaseAll();
      await added.session.ended;
      const reclaim = await vi.waitFor(async () => {
        const reclaim = await harness.sessionHost.readIdleHost(signal);
        expect(reclaim).toBeDefined();
        return reclaim!;
      }, { timeout: 60_000 });
      expect(await reclaim.stop(signal)).toBe(true);
      await harness.hosts[0]!.host.whenEnded;
      expect(harness.hosts[0]!.exit).toHaveBeenCalledExactlyOnceWith(0);
    } finally {
      intent.abort();
      await held;
      harness.releaseAll();
    }
  });

  it('prestarts ONE host on New Session intents, preloads the runner once, and the next Session joins that host', { timeout: 120_000 }, async () => {
    const launchesBefore = census.hostLaunches;
    const preloadsBefore = census.runnerPreloads;
    const harness = await createHarness();
    // No intent, no host: an idle daemon starts nothing.
    expect(census.hostLaunches - launchesBefore).toBe(0);

    // Two devices open New Session on this Machine at once.
    const phone = new AbortController();
    const web = new AbortController();
    const held = [harness.sessionHost.prestart(phone.signal), harness.sessionHost.prestart(web.signal)];
    await vi.waitFor(() => expect(census.runnerPreloads - preloadsBefore).toBe(1), { timeout: 60_000 });
    expect(census.hostLaunches - launchesBefore).toBe(1);

    // The Session created after the intent runs in the prestarted host: no second launch, no second preload.
    const a = await harness.spawnSession('prestarted-a');
    expect(a.result).toMatchObject({ type: 'success', sessionId: 'prestarted-a' });
    expect(census.hostLaunches - launchesBefore).toBe(1);
    expect(census.runnerPreloads - preloadsBefore).toBe(1);

    // The intents end (New Session closed) while the Session runs: the host stays for it.
    phone.abort();
    web.abort();
    await Promise.all(held);
    const host = harness.hosts.at(-1)!;
    expect(host.exit).not.toHaveBeenCalled();
    harness.releaseAll();
    await a.record.hostedSession!.observed;
    expect(host.exit).not.toHaveBeenCalled();
  });

  it('ends an empty host on daemon replacement when only its host descriptor was published', { timeout: 120_000 }, async () => {
    const previous = await createHarness();
    const preloadsBeforeReplacement = census.runnerPreloads;
    // The old daemon disappeared after the detached host published its descriptor, before it
    // could hold the host or add a Session. There is no per-Session marker to reattach.
    await census.startHost!();
    const stranded = previous.hosts[0]!;
    expect(previous.tracked.size).toBe(0);

    const replacement = createSessionHostPlacement({ processEnv: process.env, logDebug: () => {} });
    expect(replacement.adoptReattachedSessions({
      trackedSessions: [],
      observeExit: () => { throw new Error('No Session exit to observe'); },
      readPersistedLifecycle: async () => { throw new Error('No Session lifecycle to read'); },
      stopReattachedSession: async () => { throw new Error('No Session to stop'); },
    })).toBe(0);

    await stranded.host.whenEnded;
    expect(stranded.exit).toHaveBeenCalledWith(0);
    expect(census.runnerPreloads).toBe(preloadsBeforeReplacement);
  });

  it('ends the spare host it was still starting when its replacement took over', { timeout: 120_000 }, async () => {
    // The host only takes orders from the daemon whose state is published, and that is the new one by now.
    const harness = await createHarness(undefined, async () => await captureProcessBirthWitness(process.ppid));
    endedHostProcesses.length = 0;
    const warming = harness.sessionHost.setIdleWarmth(true);
    const stopping = vi.waitFor(() => expect(harness.hosts).toHaveLength(1), { timeout: 60_000 })
      .then(() => vi.waitFor(() => expect(endedHostProcesses).toHaveLength(1), { timeout: 10_000 }));
    // The operating system reports the end of the process the daemon launched.
    void stopping.then(() => harness.hosts[0]!.exit(0), () => undefined);
    await stopping;
    expect(endedHostProcesses).toEqual([expect.objectContaining({ targets: [{ pid: process.pid }], tree: false })]);
    await warming;
    await harness.sessionHost.stopIdleHost();
    expect(harness.sessionHost.isRunning?.()).toBe(false);
    expect(endedHostProcesses).toHaveLength(1);
  });

  it('reuses the prestarted host after the intent ends without creating a Session', { timeout: 120_000 }, async () => {
    const launchesBefore = census.hostLaunches;
    const harness = await createHarness();
    const intent = new AbortController();
    const held = harness.sessionHost.prestart(intent.signal);
    await vi.waitFor(() => expect(harness.hosts).toHaveLength(1), { timeout: 60_000 });
    const prestarted = harness.hosts[0]!;
    intent.abort();
    await held;
    expect(prestarted.exit).not.toHaveBeenCalled();

    const b = await harness.spawnSession('after-abandoned-intent');
    expect(b.result).toMatchObject({ type: 'success', sessionId: 'after-abandoned-intent' });
    expect(census.hostLaunches - launchesBefore).toBe(1);
    harness.releaseAll();
    await b.record.hostedSession!.observed;
  });

  it('keeps the host idle after the prestart intent disconnects during daemon admission', { timeout: 120_000 }, async () => {
    let admissionStarted!: () => void;
    const started = new Promise<void>(resolve => { admissionStarted = resolve; });
    let finishAdmission!: () => void;
    const admitted = new Promise<void>(resolve => { finishAdmission = resolve; });
    const harness = await createHarness(undefined, async () => {
      admissionStarted();
      await admitted;
      return captureProcessBirthWitness(process.pid);
    });
    const intent = new AbortController();
    const held = harness.sessionHost.prestart(intent.signal);
    await started;
    expect(hostSockets.size).toBe(1);
    const serverSocket = [...hostSockets][0]!;
    const serverClosed = once(serverSocket, 'close');
    intent.abort();
    await held;
    await serverClosed;
    expect(serverSocket.destroyed).toBe(true);
    finishAdmission();
    const signal = new AbortController().signal;
    await vi.waitFor(async () => expect(await harness.sessionHost.readIdleHost(signal)).toBeDefined(), { timeout: 60_000 });
    expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();
  });

  it('releases the New Session hold if its connection breaks', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const preloadsBeforeIntent = census.runnerPreloads;
    const intent = new AbortController();
    void harness.sessionHost.prestart(intent.signal);
    // A connected socket can still be awaiting admission. Preload starts inside the accepted hold.
    await vi.waitFor(() => expect(census.runnerPreloads).toBe(preloadsBeforeIntent + 1), { timeout: 60_000 });
    for (const socket of hostSockets) socket.destroy();
    const signal = new AbortController().signal;
    await vi.waitFor(async () => expect(await harness.sessionHost.readIdleHost(signal)).toBeDefined(), { timeout: 60_000 });
    expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();
    intent.abort();
  });
});
