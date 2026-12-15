import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { execFileSync } from 'node:child_process';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { EventEmitter, once } from 'node:events';
import { rm } from 'node:fs/promises';
import { join, resolve as resolvePath } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// Isolated Happier home: the host publishes its endpoint descriptor and the daemon its markers here.
const testHome = vi.hoisted(() => {
  const home = `${process.env.TMPDIR ?? '/tmp'}/happier-daemon-session-host-${process.pid}-${Date.now()}`;
  process.env.HAPPIER_HOME_DIR = home;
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
  runnerLaunches: 0,
  /** Runner-code preloads the hosts performed (a prestarted host loads the runner before its first Session). */
  runnerPreloads: 0,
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
      // The launched process is a launch supervisor (Linux scope exec): its pid is not the host's.
      // The host names its own pid on its ready line.
      Object.assign(child, { pid: SUPERVISOR_PID, exitCode: null, signalCode: null, stdout, stderr: new PassThrough(), kill: () => true });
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
const peerHelper = vi.hoisted(() => ({ path: null as string | null }));
vi.mock('@/subprocess/supervision/processCustody', async (original) => ({
  ...(await original<typeof import('@/subprocess/supervision/processCustody')>()),
  resolveProcessCustodyPeerIdentityExecutable: () => peerHelper.path,
}));

import type { Metadata } from '@/api/types';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { startSessionHost } from '@/agent/runtime/lifecycle/sessionHost';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';

import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { createOnHappySessionWebhook } from '../sessions/onHappySessionWebhook';
import type { SessionTrackingKey } from '../sessions/sessionTrackingKey';
import { createSpawnLifecycleCallbacks } from '../spawn/createSpawnLifecycleCallbacks';
import { persistAcceptedSpawnMarker } from '../spawn/persistAcceptedSpawnMarker';
import { spawnRegularProcessAndWaitForWebhook } from '../spawn/spawnRegularProcessAndWaitForWebhook';
import type { TrackedSession } from '../types';
import type { ChildExit } from '../sessions/onChildExited';

import { bindHostedSessionLiveWork, sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { SessionHost } from '@/agent/runtime/lifecycle/sessionHost';
import { SESSION_HOLDER_ADOPT_ENV_KEY } from '@/subprocess/supervision/sessionHolder';
import { endLocalSessionHostSession, holdLocalSessionHost, SESSION_HOST_HANDOVER_EXIT_CODE, type SessionHostLaunchRecordV1 } from '@/session/transport/rpc/localSessionRpcChannel';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { createRunnerAgentSessionBootstrapAuthorization } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { SessionHostLaunchAccountChangedError } from '@/agent/runtime/lifecycle/sessionHostCredentialHold';
import { PLUGIN_MANIFEST as codexManifest } from '../../../../../packages/plugins/codex/src/manifest';

import { createSessionRunnerRespawnManager } from '../processSupervision/sessionRunnerRespawn';
import { createSparedHeldAgentCustody } from '../processSupervision/sparedHeldAgents';
import type { OwnerRemainderPort } from '../processes/endOwnerRemainder';
import { createOnChildExited } from '../sessions/onChildExited';

import { createDaemonSessionHost, createSessionHostPlacement } from './daemonSessionHost';
import { requestConnectedServiceSessionRestartSignal } from '../connectedServices/sessionAuthSwitch/requestConnectedServiceSessionRestartSignal';
import axios from 'axios';
import { createAccountScopedCryptoMaterialSnapshotV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import type { ApiMachineClient } from '@/api/apiMachine';
import { createStopSession } from '../sessions/stopSession';
import { retireExactTerminalControlServiceability, retireStoppedPlainRunnerControlServiceability } from '../sessions/retireTerminalControlServiceability';
import { waitForTrackedRunnerProcessesExit } from '../sessions/waitForTrackedRunnerProcessesExit';
import { readSessionMarker } from '../sessionRegistry';
import { buildTrackedSessionFromMarker } from '../sessions/trackedSessionFromMarker';
import { resolveSessionRunnerRestartEligibility } from '../sessionRunnerRuntime/resolveRestartEligibility';
import { reportSessionRunnerFailure } from '@/cli/resolveSessionRunnerFailureExitCode';
import { endSessionCommand } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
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
  readTrustedCaller: Parameters<typeof startSessionHost>[0]['readTrustedCaller'] = () => captureProcessBirthWitness(process.pid)) {
  peerHelper.path ??= resolvePeerHelper();
  const releaseSessions: Array<() => void> = [];
  const hostedEnvironments: Array<Readonly<Record<string, string | undefined>>> = [];
  const hostedLaunches: SessionHostLaunchRecordV1[] = [];
  const hosts: InProcessHost[] = [];
  census.startHost = async () => {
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
      runSessionCommand: async (_argv, launch) => {
        hostedEnvironments.push({ ...sessionProcessEnvironment() });
        hostedLaunches.push(launch);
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
      preloadSessionRunner: async () => { census.runnerPreloads += 1; },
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
  const exits: Array<Readonly<{ pid: number; exit: ChildExit }>> = [];
  let observeExit: (pid: number, exit: ChildExit) => Promise<void> = async () => {};
  if (startupFailure) observeExit = createOnChildExited({ trackedSessionsByKey: tracked,
    spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => null });
  const onChildExited = async (pid: number, exit: ChildExit) => {
    exits.push({ pid, exit });
    await observeExit(pid, exit);
  };
  const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(testHome, 'device-local-key.json') });
  const callbacks = createSpawnLifecycleCallbacks({
    connectedServicesBindingsRaw: null, catalogAgentId: null, materializationKey: 'fixture',
    hasConnectedServiceAuth: () => false, getSpawnResourceCleanupOnExit: () => null,
    onSpawnResourceCleanupArmed: () => {}, spawnResourceCleanupByKey: new Map(),
    getSessionAttachCleanup: () => null, setSessionAttachCleanup: () => {}, sessionAttachCleanupByKey: new Map(),
    persistAcceptedSpawnMarker: async (session, options) => {
      accepted.push(session);
      await persistAcceptedSpawnMarker({ trackedSession: session, deviceLocalSecretStorage, ...options });
    },
  });
  const sessionHost = createDaemonSessionHost({
    processEnv: { ...process.env, HAPPIER_HOME_DIR: configuration.happyHomeDir },
    directory: testHome,
    logDebug: () => {},
  });
  const report = createOnHappySessionWebhook({
    trackedSessionsByKey: tracked, spawnAwaiterByKey: awaiters,
    readProcessIdentityByPidFn: async (pid) => ({ pid, processStartTimeMs: 1_000, command: HOST_COMMAND }),
    readCredentialsFn: async () => null,
  });
  // One spawn at a time, so each report reaches the Session that spawn just tracked.
  let spawnQueue: Promise<unknown> = Promise.resolve();
  type LaunchFacts = Pick<Parameters<typeof spawnRegularProcessAndWaitForWebhook>[0],
    'sessionHostLaunchAccount' | 'runnerAgentSessionBootstrapAuthorization'>;
  const spawnSession = (sessionId: string, extraEnv: Record<string, string> = {}, launch: LaunchFacts = {}) => {
    const run = spawnQueue.then(() => spawnOneSession(sessionId, extraEnv, launch));
    spawnQueue = run.catch(() => undefined);
    return run;
  };
  const startSpawn = (extraEnv: Record<string, string> = {}, launch: LaunchFacts = {}) =>
    spawnRegularProcessAndWaitForWebhook({
      args: ['codex', '--happy-starting-mode', 'remote', '--started-by', 'daemon'], directory: testHome, options: { directory: testHome }, trackedSpawnOptions: { directory: testHome },
      normalizedExistingSessionId: '', effectiveResume: '', directoryCreated: false, extraEnvForChildWithMessage: extraEnv,
      processEnv: { ...process.env, HAPPIER_HOME_DIR: configuration.happyHomeDir },
      trackedSessionsByKey: tracked, spawnAwaiterByKey: awaiters, spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
      resolveCanonicalTrackedSessionId: trackingKey => tracked.get(trackingKey)?.happySessionId ?? '',
      onChildExited,
      spawnLifecycleCallbacks: callbacks, cleanupSpawnResources: () => {}, logDebug: () => {}, warn: () => {},
      sessionHost,
      ...launch,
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
    setExitObserver: (observer: (pid: number, exit: ChildExit) => Promise<void>) => { observeExit = observer; },
    releaseAll: () => { for (const release of releaseSessions.splice(0)) release(); },
    /** Daemon restart: hand the reattached Sessions of a live host to this daemon's session host. */
    adoptReattached: (sessions: readonly TrackedSession[], isCurrentRuntime?: (processCommand: string) => boolean) =>
      sessionHost.adoptReattachedSessions({ trackedSessions: sessions, observeExit: onChildExited,
        readPersistedLifecycle: async () => ({ metadata: {}, archivedAt: null }),
        stopReattachedSession: async () => { throw new Error('Unexpected Stop for a continuing Session'); },
        ...(isCurrentRuntime ? { isCurrentRuntime } : {}) }),
  };
}

/** The host process dies (SIGKILL): every host connection breaks and the daemon observes its exit. */
async function crashLatestHost(harness: Awaited<ReturnType<typeof createHarness>>): Promise<void> {
  for (const socket of hostSockets) socket.destroy();
  // The in-process stand-in stops serving (a dead process serves nothing) before its exit is seen.
  const inProcess = harness.hosts.at(-1)!;
  const child = census.hostChildren.at(-1)!;
  child.signalCode = 'SIGKILL';
  inProcess.process.emit('SIGTERM');
  await inProcess.host.whenEnded;
  child.emit('exit', null, 'SIGKILL');
}

const HOST_COMMAND = '/runtime/bin/happier session-host';

afterEach(async () => {
  for (const inProcess of [...liveInProcessHosts]) {
    inProcess.process.emit('SIGTERM');
    await inProcess.host.whenEnded;
  }
});
afterAll(async () => {
  await rm(testHome, { recursive: true, force: true });
});

describe('session host launch', () => {
  it('cancels only the waiting launch while a second launch joins the same cold host', async () => {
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
    const cancelled = add('cancelled-cold', controller.signal);
    const surviving = add('surviving-cold');
    let cancelledStatus: string | undefined;
    void cancelled.then(result => { cancelledStatus = result.status; });
    try {
      await vi.waitFor(() => expect(census.hostLaunches).toBe(launchesBefore + 1));
      controller.abort();
      await vi.waitFor(() => expect(cancelledStatus).toBe('cancelled'));
      allowReady.resolve();
      const added = await surviving;
      expect(added.status).toBe('added');
      expect(census.hostLaunches).toBe(launchesBefore + 1);
      expect(harness.hosts[0]!.host.watchSession('cancelled-cold')).toBeNull();
      expect(harness.hosts[0]!.host.watchSession('surviving-cold')).not.toBeNull();
    } finally {
      allowReady.resolve();
      await Promise.all([cancelled, surviving]);
      harness.releaseAll();
    }
  });

  it('ends an Add admitted after its launch was cancelled without stopping the survivor', async () => {
    const reached = Promise.withResolvers<void>();
    const admit = Promise.withResolvers<void>();
    let peerReads = 0;
    const harness = await createHarness(undefined, async () => {
      if (++peerReads === 1) {
        reached.resolve();
        await admit.promise;
      }
      return captureProcessBirthWitness(process.pid);
    });
    const controller = new AbortController();
    const cancelled = harness.sessionHost.addSession(
      { trackingKey: 'cancelled-in-add', argv: ['codex'], env: {}, cwd: testHome }, undefined, controller.signal);
    const surviving = harness.sessionHost.addSession(
      { trackingKey: 'surviving-in-add', argv: ['codex'], env: {}, cwd: testHome });
    let cancelledStatus: string | undefined;
    void cancelled.then(result => { cancelledStatus = result.status; });
    try {
      await reached.promise;
      expect((await surviving).status).toBe('added');
      controller.abort();
      await vi.waitFor(() => expect(cancelledStatus).toBe('cancelled'));
      admit.resolve();
      await vi.waitFor(() => {
        expect(harness.hostedEnvironments).toHaveLength(2);
        expect(harness.hosts[0]!.host.watchSession('cancelled-in-add')).toBeNull();
      });
      expect(harness.hosts[0]!.host.watchSession('surviving-in-add')).not.toBeNull();
    } finally {
      admit.resolve();
      await Promise.all([cancelled, surviving]);
      harness.releaseAll();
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
        .toEqual([[expect.any(String), expect.objectContaining({ status: 'refused', launchMode: 'cold_host',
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

describe.skipIf(process.platform === 'win32')('daemon session host placement', () => {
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
    await expect(a.record.hostedSession!.end()).resolves.toBe(true);
    await a.record.hostedSession!.observed;
    expect(harness.exits).toEqual([{ pid: process.pid, exit: expect.objectContaining({ trackingKey: a.record.trackingKey }) }]);
    expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();

    harness.releaseAll();
    await b.record.hostedSession!.observed;
    expect(harness.exits.map(({ exit }) => exit.trackingKey)).toEqual([a.record.trackingKey, b.record.trackingKey]);
  });

  it('settles Stop from the exact hosted end report after the endpoint retires', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const started = await harness.spawnSession('stop-during-hosted-exit');
    const { record } = started;
    const host = harness.hosts[0]!;
    let settleExit!: () => void;
    const settlement = new Promise<void>(resolve => { settleExit = resolve; });
    const machine = {
      captureMachineSessionTerminal: async (sessionId: string) => ({ v: 1 as const, status: 'already_inactive' as const, sessionId }),
      finalizeMachineSessionTerminal: async () => { throw new Error('Inactive Session cannot finalize again'); },
    } satisfies Pick<ApiMachineClient, 'captureMachineSessionTerminal' | 'finalizeMachineSessionTerminal'>;
    const observeExit = createOnChildExited({ trackedSessionsByKey: harness.tracked, spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => machine as ApiMachineClient });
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

  it('refuses Stop completion when a hosted watch channel is lost without a command-end report', { timeout: 120_000 }, async () => {
    const harness = await createHarness();
    const { record } = await harness.spawnSession('stop-during-host-loss');
    const host = harness.hosts[0]!;
    const hosted = record.hostedSession!;
    const observeExit = createOnChildExited({
      trackedSessionsByKey: harness.tracked, spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => null,
    });
    harness.setExitObserver(async (pid, exit) => { await observeExit(pid, exit); });
    const stop = createStopSession({
      trackedSessionsByKey: harness.tracked,
      waitForTrackedRunnersExit: async () => { throw new Error('Hosted Stop must use its Session end observer'); },
      retireUpstreamAuthorityBeforeProcessStop: async () => {
        expect(harness.tracked.get(record.trackingKey)).toBe(record);
        host.exit(1);
        await hosted.observed;
        expect(harness.tracked.has(record.trackingKey)).toBe(false);
        expect(hosted.hasReportedCommandEnd?.()).toBe(false);
        return true;
      },
    });
    try {
      await expect(stop(record.happySessionId!)).resolves.toEqual({
        status: 'incomplete', reason: 'runner_signal_incomplete',
      });
    } finally {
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
      const now = 104_558;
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
        .toEqual({ idleStopAt: [60_001], exclusion: 'footprint_unknown' });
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
          ...(record === a.record ? { lifecycleState: 'running', lifecycleStateSince: 1 } : {}) },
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
    const machine = { captureMachineSessionTerminal: async (sessionId: string) => ({ v: 1 as const, status: 'already_inactive' as const, sessionId }),
      finalizeMachineSessionTerminal: async () => { throw new Error('Inactive Session cannot finalize again'); },
    } satisfies Pick<ApiMachineClient, 'captureMachineSessionTerminal' | 'finalizeMachineSessionTerminal'>;
    const onExit = createOnChildExited({ trackedSessionsByKey: harness.tracked, spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => machine as ApiMachineClient });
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
          terminal: { mode: 'plain', controlServiceabilityV1: { retired: true } } });
      expect(harness.tracked.has(a.record.trackingKey)).toBe(false);
      expect(harness.tracked.has(b.record.trackingKey)).toBe(true);
      expect(harness.hosts[0]!.host.watchSession(b.record.trackingKey)).not.toBeNull();
      expect(harness.hosts[0]!.exit).not.toHaveBeenCalled();
      await expect(stop(c.record.happySessionId!)).resolves.toMatchObject({
        status: 'incomplete', reason: 'terminal_control_serviceability_retirement_failed', effectAttempted: true,
        failureCause: { phase: 'stop.plain_control_serviceability_retirement', errorClass: 'AxiosError',
          errorCode: 'ERR_BAD_REQUEST', httpStatus: 403 },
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
      // The daemon spawn path: the adopt token travels in the Session environment (prepareDaemonSpawnChildEnvironment).
      spawnSession: (options, predecessor) => {
        const spawn = harness.spawnSession(predecessor.sessionId, options.adoptSessionHolder
          ? { [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify(options.adoptSessionHolder) } : {}).then(({ result }) => result);
        respawned.push(spawn);
        return spawn;
      },
      onRespawnSuccess: ({ sessionId }) => spared.handOver(sessionId),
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

  it('hands a stale host\'s live Sessions to a current host after a CLI update: the old host exits and each Session takes the adopt path', { timeout: 120_000 }, async () => {
    const first = await createHarness();
    const a = await first.spawnSession('session-a');
    const b = await first.spawnSession('session-b');
    const oldHost = first.hosts.at(-1)!;
    const launchesBeforeUpdate = census.hostLaunches;

    // The daemon restarts on a newer CLI; the live host runs the previous runtime.
    for (const socket of hostSockets) socket.destroy();
    const updated = await createHarness();
    const reattached = [a.record, b.record].map(record => ({
      trackingKey: record.trackingKey, pid: record.pid, happySessionId: record.happySessionId,
      startedBy: 'daemon' as const, processStartTimeMs: 1_000, processCommand: HOST_COMMAND,
      reattachedFromDiskMarker: true, spawnOptions: { directory: testHome },
    }) as TrackedSession);
    for (const session of reattached) updated.tracked.set(session.trackingKey, session);
    expect(updated.adoptReattached(reattached, () => false)).toBe(2);

    // The old host stops admitting and exits without ending its Sessions; each Session's end is an
    // unexpected exit (the crash path: spare held Agents, respawn into the current host, adopt).
    await vi.waitFor(() => expect(oldHost.exit).toHaveBeenCalledWith(SESSION_HOST_HANDOVER_EXIT_CODE), { timeout: 20_000 });
    await Promise.all(reattached.map(session => session.hostedSession!.observed));
    expect(updated.exits.map(({ exit }) => [exit.trackingKey, exit.reason]).sort())
      .toEqual(reattached.map(session => [session.trackingKey, 'process-missing']).sort());

    // A new Session starts a current host (the stale one is never reused).
    const c = await updated.spawnSession('session-c');
    expect(c.result).toMatchObject({ type: 'success', sessionId: 'session-c' });
    expect(census.hostLaunches - launchesBeforeUpdate).toBe(1);
    first.releaseAll();
    updated.releaseAll();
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

  it('applies offline Archive and Stop on re-adoption while reusing the host for other Sessions', { timeout: 120_000 }, async () => {
    const first = await createHarness();
    const a = await first.spawnSession('session-a');
    const b = await first.spawnSession('session-b');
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

    const machine = {
      enqueueDaemonTerminalExactTurnEnd: async () => { throw new Error('Inactive Session has no current turn to end'); },
      captureMachineSessionTerminal: async (sessionId: string) => ({ v: 1 as const, status: 'already_inactive' as const, sessionId }),
      finalizeMachineSessionTerminal: async () => { throw new Error('Inactive Session cannot finalize again'); },
    } satisfies Pick<ApiMachineClient, 'enqueueDaemonTerminalExactTurnEnd' | 'captureMachineSessionTerminal' | 'finalizeMachineSessionTerminal'>;
    restarted.setExitObserver(createOnChildExited({ trackedSessionsByKey: restarted.tracked,
      spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => machine }));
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
      stopReattachedSession: async (sessionId: string, tracked: TrackedSession) => {
        const result = await stop(sessionId, { expectedTrackedRunner: {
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
    expect(restarted.exits.map(({ exit }) => exit.trackingKey).sort()).toEqual([ra!.trackingKey, rb!.trackingKey].sort());
    expect(restarted.tracked.has(ra!.trackingKey)).toBe(false);
    expect(restarted.tracked.has(rb!.trackingKey)).toBe(false);
    expect(liveHost.host.watchSession(rc!.trackingKey)).not.toBeNull();
    expect(liveHost.exit).not.toHaveBeenCalled();

    // A new Session joins the reattached host: no host launch.
    const d = await restarted.spawnSession('session-d');
    expect(d.result).toMatchObject({ type: 'success', sessionId: 'session-d' });
    expect(census.hostLaunches).toBe(launchesBeforeRestart);

    first.releaseAll();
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
    expect(await a.session.end()).toBe(true);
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
