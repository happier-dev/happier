import axios from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configuration, reloadConfiguration } from '@/configuration';
import { readSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createOnChildExited } from '@/daemon/sessions/onChildExited';
import { createOnHappySessionWebhook } from '@/daemon/sessions/onHappySessionWebhook';
import { startDaemonSessionControlRuntime } from '@/daemon/startup/startDaemonSessionControlRuntime';
import { createDaemonSessionMutationCustody } from '@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { warmActiveAccountSettingsSnapshotBestEffort } from '@/settings/accountSettings/warmActiveAccountSettingsSnapshot';
import type { TrackedSession } from '@/daemon/types';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { cloudEngines } from '@/testkit/engines/cloud';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { ingestPluginManifestV2, type ExactSessionTurnEndMutationV1 } from '@happier-dev/protocol';
import { createDeferred } from '@/testkit/async/deferred';
import { createAccountEncryptionCurrentnessFixture, createSessionListResponseFixture,
  createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt, type BootstrapMachineSyncRuntimeParams } from './bootstrapMachineSyncRuntime';

vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async () => ({ port: 44322, stop: async () => {} }),
}));

type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;

/** What the Home keeps of a Session whose runner died with this computer. */
type HomeSession = {
  active: boolean;
  activeTurnId?: string;
  cloudTurn?: Readonly<{ turnId: string; agentTurnId: string; launcher?: string; starter?: string }>;
  metadata?: Record<string, unknown>;
  /** When the Home saw the runner's connection end; it did not see it while the Session still looks connected. */
  connectionEndedAt?: number;
  messages: Array<{ localId: string; at: number; owner?: string }>;
  /** A guest Session that left no sign-in here; the marker names no requester whose messages could be asked for. */
  guestWithoutSignIn?: true;
};

/** The Home's HTTP and socket are the replaced boundary; the markers and the Account settings owner are real. */
describe('a computer that finds a dead runner asks for its waiting messages', () => {
  const machineId = 'machine';
  const attribution = (accountId: string) => ({ serverId: configuration.activeServerId, accountId, machineId, installationId: 'installation' });
  const token = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
  const previousHome = process.env.HAPPIER_HOME_DIR;
  let root: string;
  let retire: (() => Promise<void>) | undefined;
  let pid = 0;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'happier-dead-runner-message-'));
    process.env.HAPPIER_HOME_DIR = root;
    reloadConfiguration();
    resetActiveAccountSettingsSnapshotForTests();
    pid = 99_990_000;
  });

  afterEach(async () => {
    await retire?.();
    retire = undefined;
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
    if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR; else process.env.HAPPIER_HOME_DIR = previousHome;
    reloadConfiguration();
    await rm(root, { recursive: true, force: true });
  });

  async function computer(sessions: Record<string, HomeSession>, options: Readonly<{
    ownPolicy?: () => Promise<string>;
    guestPolicy?: string;
    guestSignedOut?: boolean;
    running?: (sessionId: string) => boolean;
    hostedCommandEnded?: true;
    respawning?: (sessionId: string) => boolean;
    refuseAsk?: () => boolean;
    spawn?: BootstrapMachineSyncRuntimeParams['spawnSessionForInternalResume'];
    watchedTerminal?: true;
  }> = {}) {
    const asks: string[] = [];
    const turnEnds: ExactSessionTurnEndMutationV1[] = [];
    const pendingReads: string[] = [];
    const markers: Record<string, ReturnType<typeof legacyPidSessionTrackingKey>> = {};
    for (const [sessionId, session] of Object.entries(sessions)) {
      const owner = session.cloudTurn?.launcher ?? session.messages.find(message => message.owner)?.owner;
      const trackingKey = markers[sessionId] = legacyPidSessionTrackingKey(++pid);
      if (options.watchedTerminal) continue;
      await writeSessionMarker({ trackingKey, pid, processStartTimeMs: 1, happySessionId: sessionId, startedBy: 'daemon',
        activeTurnId: session.activeTurnId ?? session.cloudTurn?.turnId,
        ...(owner ? { requesterWorkAttributionV1: attribution(owner) } : {}),
        ...(session.guestWithoutSignIn ? { scopedSessionRequester: {
          homeServerIdentityId: 'home', attribution: attribution('guest') } } : {}) });
      if (options.hostedCommandEnded && session.cloudTurn) {
        const tracked: TrackedSession = {
          trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon', processStartTimeMs: 1,
          activeTurnId: session.cloudTurn.turnId, stopRequestedAtMs: 13,
          happySessionMetadataFromLocalWebhook: session.metadata as TrackedSession['happySessionMetadataFromLocalWebhook'],
          hostedSession: { hasReportedCommandEnd: () => true } as NonNullable<TrackedSession['hostedSession']>,
        };
        const admissionDrain = createDaemonAdmissionDrain();
        const release = admissionDrain.beginTemporaryDrain(true);
        const onChildExited = createOnChildExited({
          admissionDrain, trackedSessionsByKey: new Map([[trackingKey, tracked]]),
          spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
          getApiMachineForSessions: () => ({
            captureMachineSessionTerminal: async sessionId => ({ v: 1, status: 'already_inactive', sessionId }),
            finalizeMachineSessionTerminal: async () => { throw new Error('Already inactive'); },
            enqueueDaemonTerminalExactTurnEnd: async end => { turnEnds.push(end); },
          }),
        });
        try {
          await onChildExited(pid, { reason: 'process-exited', code: 0, signal: null, trackingKey });
          expect(turnEnds).toEqual([]);
          expect(await readSessionMarker(trackingKey)).toMatchObject({
            activeTurnId: session.cloudTurn.turnId, hostedCommandEnded: true,
          });
        } finally {
          release();
        }
      }
    }
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const { pathname } = new URL(String(url));
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (pathname === '/v2/account/settings') return { status: 200, data: { version: 1,
        content: { t: 'plain', v: { sessionInactiveResumePolicy: await (options.ownPolicy ?? (async () => 'online_only'))() } } } };
      const [, turnSessionId] = /^\/v1\/sessions\/([^/]+)\/turns$/u.exec(pathname) ?? [];
      if (turnSessionId) {
        const cloudTurn = sessions[turnSessionId]?.cloudTurn;
        return { status: 200, data: { v: 1, sessionId: turnSessionId, updatedAt: 12,
          ...(cloudTurn ? { latestTurnId: cloudTurn.turnId,
            latestTurnAuthorityInput: { turnId: cloudTurn.turnId, localId: 'accepted-input', observedAt: 11 } } : {}),
          turns: cloudTurn ? [{ turnId: cloudTurn.turnId, agentTurnId: cloudTurn.agentTurnId, status: 'in_progress', startedAt: 11, updatedAt: 12 }] : [] } };
      }
      const [, inputSessionId] = /^\/v2\/sessions\/([^/]+)\/messages\/by-local-id\/accepted-input$/u.exec(pathname) ?? [];
      if (inputSessionId) {
        const turn = sessions[inputSessionId]!.cloudTurn!;
        return { status: 200, data: { message: { id: 'input', localId: 'accepted-input', seq: 1,
          createdAt: 10, updatedAt: 11, content: { t: 'plain', v: {} }, messageRole: 'user',
          turnStartWitnessId: turn.turnId, acceptedTurnId: turn.turnId,
          inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: turn.starter ?? 'owner', sessionRelationship: 'owner' } } } };
      }
      const [, sessionId, pending] = /^\/v2\/sessions\/([^/]+)(\/pending)?$/u.exec(pathname) ?? [];
      const session = sessionId ? sessions[sessionId] : undefined;
      if (session && pending) {
        const authorization = config?.headers?.Authorization;
        pendingReads.push(authorization === `Bearer ${token('guest')}` ? 'guest' : 'owner');
        return { status: 200, data: { pendingVersion: 1, pending: session.messages.map(message => ({
          localId: message.localId, status: 'queued', deliveryStatus: { status: 'queued' }, requestedAction: { v: 1, kind: 'enqueue' },
          createdAt: message.at, updatedAt: message.at })) } };
      }
      if (session) return { status: 200, data: { session: { ...createSessionRecordFixture({ id: sessionId, active: session.active, encryptionMode: 'plain',
        pendingCount: session.messages.length, pendingVersion: 1,
        metadataLayoutVersion: 0, metadataVersion: 1, metadata: JSON.stringify({ machineId, path: root, ...session.metadata }),
        ...(session.guestWithoutSignIn ? { share: { accessLevel: 'edit', canApprovePermissions: false } } : {}) }),
        runtimeActivityState: session.connectionEndedAt === undefined ? 'idle' : 'unknown', runtimeActivityActiveCount: 0,
        runtimeActivityObservedAt: session.connectionEndedAt ?? 1, runtimeActivityRevision: 1 } } };
      return { status: 200, data: pathname === '/v2/sessions' ? createSessionListResponseFixture([]) : {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async url => ({ status: 200,
      data: String(url).includes('/v2/follows/pending-receivers') ? { ok: true, v: 1, sessionIds: [] } : {} }));
    vi.spyOn(axios, 'patch').mockImplementation(async (url, body, config) => {
      const [, sessionId, localId] = /^\/v2\/sessions\/([^/]+)\/pending\/([^/]+)\/action$/u.exec(new URL(String(url)).pathname) ?? [];
      if (!sessionId) return { status: 200, data: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 2 }, agentState: { version: 0 } } };
      // Only then does the Home no longer count the dead runner as running.
      expect(sessions[sessionId]!.active).toBe(false);
      expect(body).toEqual({ requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
      if (options.refuseAsk?.()) throw new Error('Home is unavailable');
      const authorization = String(config?.headers?.Authorization);
      asks.push(`${sessionId}/${localId} as ${authorization === `Bearer ${token('guest')}` ? 'guest'
        : authorization === `Bearer ${token('owner')}` ? 'owner' : 'nobody'}`);
      return { status: 200, data: { ok: true, didUpdate: true, requestedAction: { v: 1, kind: 'enqueue' } } };
    });
    let onConnect: (() => void | Promise<void>) | undefined;
    const transport = {
      ...createApiMachineTransportFixture(),
      connect: (input: { onConnect?: () => void | Promise<void> }) => { onConnect = input.onConnect; },
      setRPCHandlers: () => ({ restoreSessionAccountUsageLimitRecovery: async () => {} }),
      registerLiveStreamRelayRoutes: () => {},
      listPendingRequesterSessionBootstraps: async () => [], listWaitingGuestStarts: async () => [],
      onPendingSessionActivationHint: () => () => {}, waitForStartupAgentIsolation: async () => true,
      updateDaemonState: async () => 'published' as const, updateMachineMetadata: async () => 'published' as const,
      requestSessionMessageReplyRecoveryForSession: async () => {},
      emitExternalSessionTranscriptUpdate: () => {},
      sendMachineLiveStreamRelayEnvelope: () => {},
      getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
      enqueueDaemonTerminalExactTurnEnd: async (mutation: ExactSessionTurnEndMutationV1) => { turnEnds.push(mutation); },
      captureMachineSessionTerminal: async (sessionId: string): ReturnType<MachineClient['captureMachineSessionTerminal']> =>
        sessions[sessionId]!.active ? { v: 1, status: 'captured', sessionId, authority: { kind: 'generation', publisherGeneration: '1' } }
          : { v: 1, status: 'already_inactive', sessionId },
      finalizeMachineSessionTerminal: async ({ sessionId }: { sessionId: string }): ReturnType<MachineClient['finalizeMachineSessionTerminal']> => {
        sessions[sessionId]!.active = false;
        return { v: 1, status: 'closed', sessionId };
      },
    };
    const guest = { bootstrap: { credentials: { token: token('guest'), encryption: null }, serverHttpBaseUrl: configuration.serverUrl,
      attribution: attribution('guest'), isCurrent: async () => true,
      getBoundSessionId: () => Object.keys(sessions).find(sessionId => sessions[sessionId]?.messages.some(message => message.owner === 'guest')),
      savedSecretOperationContext: { readSnapshot: () => ({ settings: { sessionInactiveResumePolicy: options.guestPolicy ?? 'online_only' } }) } },
      isCurrent: async () => true };
    const credentials = { token: token('owner'), encryption: null };
    const runtime = await bootstrapMachineSyncRuntime({
      cliVersion: 'test', machineId,
      machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
      credentials,
      preferredHost: 'host.local', happyHomeDir: root, happyLibDir: root, filesystemAccessPolicy: { kind: 'osUser' },
      takeoverRequested: false, isShuttingDown: () => false,
      createConnectedApiMachine: () => transport as unknown as MachineClient,
      attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
      startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
      spawnSession: async () => { throw new Error('The Home decides about the start'); },
      spawnSessionForInternalResume: options.spawn ?? (async () => ({ type: 'error', errorCode: 'UNEXPECTED', errorMessage: 'not here' })),
      stopSession: async () => ({ status: 'stopped' }),
      isSessionAlreadyRunning: async sessionId => options.running?.(sessionId) === true,
      isSessionRespawnPending: sessionId => options.respawning?.(sessionId) === true,
      requesterServerId: configuration.activeServerId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId }),
      readRequesterSessionCredentialBindings: async () => ({ status: 'ready', bindings: [] }),
      // Requester custody boundary; its own suite covers recovery.
      resolveRequesterSessionRuntimeContext: async (_sessionId, stamp) =>
        stamp?.accountId === 'guest' && !options.guestSignedOut ? guest as never : null,
      releaseRequesterSessionRuntimeContext: async () => {},
      loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
      directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
      connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null, daemonServerWorkScheduler: {} as never,
    });
    retire = () => retireMachineSyncRuntimeAttempt(runtime);
    return { asks, pendingReads, turnEnds, connect: async () => { await onConnect!(); },
      keepsMarker: async (sessionId: string) => await readSessionMarker(markers[sessionId]!) !== null,
      closeTerminal: async (sessionId: string, close: 'normal-exit' | 'hangup' | 'process-missing', requester?: string) => {
        if (!options.watchedTerminal) throw new Error('Expected a watched terminal');
        const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>();
        const report = createOnHappySessionWebhook({ trackedSessionsByKey, spawnAwaiterByKey: new Map(),
          getParentPidFn: () => null, findHappyProcessByPidFn: async () => null,
          readProcessIdentityByPidFn: async () => null, readCredentialsFn: async () => null });
        await report(sessionId, { path: root, host: 'host.local', homeDir: root, happyHomeDir: root,
          happyLibDir: root, happyToolsDir: root, hostPid: pid, startedBy: 'terminal', machineId });
        const [tracked] = trackedSessionsByKey.values();
        if (!tracked) throw new Error('Expected the terminal report to register its runner');
        if (requester) tracked.requesterWorkAttributionV1 = attribution(requester);
        const custody = createDaemonSessionMutationCustody({ credentials });
        const checks = vi.fn(runtime.recoverWaitingSessionStart);
        let connected = false;
        const daemon = await startDaemonSessionControlRuntime({
          machineId, serverId: configuration.activeServerId, serverBaseUrl: configuration.apiServerUrl,
          externalActionAccountId: 'owner', credentials, daemonSessionMutationCustody: custody,
          connectedServicesMaterializationBaseDir: join(root, 'connected-services'),
          api: {} as never, recoverWaitingSessionStart: checks,
          getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
          trackedSessionsByKey, spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
          spawnWebhookTimeoutByKey: new Map(), getApiMachineForSessions: () => connected ? transport as unknown as MachineClient : null,
          spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(), connectedServicesRestartRequestedSessions: new Set(),
          isShuttingDown: () => false,
          startupTerminalRecovery: { disconnectedTerminalHostCandidates: [], unresolvedTerminalHostSessionIds: [] },
          beforeShutdown: async () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {}, processEnv: {},
        });
        connected = true;
        try {
          await warmActiveAccountSettingsSnapshotBestEffort({ credentials, notificationChannels: 'skip' });
          await daemon.onChildExited(pid, { reason: close === 'process-missing' ? close : 'process-exited',
            code: close === 'normal-exit' ? 0 : null, signal: close === 'hangup' ? 'SIGHUP' : null, trackingKey: tracked.trackingKey });
          expect(trackedSessionsByKey.size).toBe(0);
          expect(sessions[sessionId]!.active).toBe(false);
          await vi.waitFor(() => expect(checks).toHaveBeenCalledTimes(1));
          await Promise.all(checks.mock.results.map(result => result.value));
        } finally {
          await daemon.stopControlServer();
          await custody.close();
        }
      } };
  }
  const message = (localId: string, at = 10, owner?: string) => ({ localId, at, ...(owner ? { owner } : {}) });

  it.each([
    { policy: 'online_only', requester: 'owner', close: 'normal-exit', asks: ['terminal/first as owner'] },
    { policy: 'when_available', requester: 'owner', close: 'hangup', asks: ['terminal/first as owner'] },
    { policy: 'online_only', requester: 'owner', close: 'process-missing', asks: ['terminal/first as owner'] },
    { policy: 'manual', requester: 'owner', close: 'normal-exit', asks: [] },
    { policy: 'when_available', requester: 'guest', close: 'normal-exit', asks: ['terminal/first as guest'] },
    { policy: 'when_available', requester: 'guest', close: 'normal-exit', guestSignedOut: true, asks: [] },
  ] as const)('uses the saved $policy choice when the watched terminal closes ($requester, $close, signedOut=$guestSignedOut)', async row => {
    const { policy, requester, close, asks } = row;
    const guest = requester === 'guest';
    const f = await computer({ terminal: { active: true, messages: [message('first', 10, requester), message('second', 11, requester)] } },
      { watchedTerminal: true, ownPolicy: async () => guest ? 'manual' : policy, guestPolicy: policy,
        guestSignedOut: 'guestSignedOut' in row && row.guestSignedOut });
    await f.closeTerminal('terminal', close, guest ? requester : undefined);
    expect(f.asks).toEqual(asks);
  });

  it('settles the exact local turn at startup when the daemon and runner disappeared before an end report', async () => {
    const turnId = 'running-local-turn';
    const f = await computer({ local: { active: true, activeTurnId: turnId, messages: [] } });
    await f.connect();
    expect(f.turnEnds).toEqual([expect.objectContaining({
      action: 'fail', sessionId: 'local', turnId, issue: expect.objectContaining({ code: 'session_host_lost' }),
    })]);
    expect(await f.keepsMarker('local')).toBe(false);
  });

  const restartCases = cloudEngines.filter(engine => !engine.unsupported.restartRunning).flatMap(engine =>
    (['waiting', 'empty', 'ended-hosted', 'kept-host', 'stopped', 'refused', 'guest', 'requester-mismatch', 'guest-signed-out'] as const)
      .filter(scenario => engine.agentId === 'kilo' || !['guest', 'requester-mismatch', 'guest-signed-out'].includes(scenario))
      .map(scenario => ({ engine, vendorId: engine.agentId, scenario })));

  it.each(restartCases)('handles the accepted $vendorId turn at paired startup ($scenario)', async ({ engine, scenario }) => {
    const vendor = engine.createVendor();
    const manifest = ingestPluginManifestV2(engine.manifest);
    if (!manifest.ok) throw new Error('Expected the Cloud Agent declaration');
    const signal = new AbortController().signal;
    const turnId = 'in-flight-cloud-turn';
    const runtime = await engine.factory({ agent: { id: engine.agentId }, signal,
      plugin: { id: manifest.manifest.id, version: manifest.manifest.version } });
    const sessions = runtime.sessions!;
    const providerSessionId = engine.retainedId;
    const runtimeDescriptorV1 = await sessions.resolveCloudSourceDescriptor!({ kind: 'resume', providerSessionId })
      ?? await sessions.resolveCloudSourceDescriptor!({ kind: 'environment', selection: engine.environment }) ?? undefined;
    const original = await sessions.open({
      kind: 'resume', sessionId: 'cloud', cwd: root, providerSessionId, runtimeDescriptorV1, sessionDirectoryKind: 'managed',
    // The stand-in supplies only the host services these Agent runtimes use.
    }, { signal, services: vendor.services, session: {
      id: 'cloud', services: { modes: { bind: () => ({ dispose() {} }) } },
    } } as unknown as AgentSessionRuntimeContext);
    const vendorTurn = createDeferred<string>();
    original.watch(event => {
      if (event.kind === 'turn-start' && event.agentTurnId) vendorTurn.resolve(event.agentTurnId);
    });
    const sending = original.send({ inputIds: ['accepted-input'], input: { text: 'Read README.md' },
      delivery: { kind: 'newTurn', turnId },
    });
    let agentTurnId: string;
    try {
      // Cursor's send keeps following the open stream after publishing acceptance.
      agentTurnId = await vendorTurn.promise;
      expect(vendor.submissions).toEqual(['Read README.md']);
    } finally {
      await original.dispose();
      await expect(sending).resolves.toEqual({ status: 'admitted' });
    }
    if (vendor.turnId) expect(agentTurnId).toBe(vendor.turnId);
    vendor.end({ text: 'Answer from the original cloud turn' });
    vendor.releaseFinishedStream?.();

    const spawn = vi.fn<BootstrapMachineSyncRuntimeParams['spawnSessionForInternalResume']>(async () =>
      scenario === 'refused' ? { type: 'error', errorCode: 'UNEXPECTED', errorMessage: 'Agent unavailable' }
        : { type: 'success', sessionId: 'cloud' });
    const guest = scenario === 'guest' || scenario === 'guest-signed-out';
    const f = await computer({ cloud: { active: true, messages: scenario === 'waiting' ? [message('waiting')] : [],
      cloudTurn: { turnId, agentTurnId, ...(guest ? { launcher: 'guest' } : {}),
        ...(guest || scenario === 'requester-mismatch' ? { starter: 'guest' } : {}) },
      metadata: { flavor: engine.agentId, runtimeDescriptorV1, nativeResumeIdentityV1: { v: 1, vendorResumeId: providerSessionId },
        ...(scenario === 'stopped' ? { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 13 } } : {}) },
    } }, { spawn, guestSignedOut: scenario === 'guest-signed-out',
      ...(scenario === 'ended-hosted' ? { hostedCommandEnded: true } : {}),
      ...(scenario === 'kept-host' ? { running: sessionId => sessionId === 'cloud' } : {}),
    });
    try {
      await f.connect();

      if (scenario === 'empty' || scenario === 'ended-hosted' || scenario === 'refused' || scenario === 'guest') {
        expect(spawn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ existingSessionId: 'cloud',
          ...(guest ? { requesterWorkAttributionV1: attribution('guest') } : {}),
        }), undefined, expect.any(AbortSignal));
      } else {
        expect(spawn).not.toHaveBeenCalled();
      }
      const ends = f.turnEnds.filter(end => end.turnId === turnId);
      if (scenario === 'waiting' || scenario === 'empty' || scenario === 'ended-hosted' || scenario === 'kept-host' || scenario === 'guest') {
        expect(ends).toEqual([]);
      } else {
        expect(ends).toHaveLength(1);
      }
      if (scenario === 'empty' || scenario === 'ended-hosted' || scenario === 'waiting' || scenario === 'refused' || scenario === 'guest') {
        expect(f.pendingReads).toEqual([guest ? 'guest' : 'owner']);
      }
      expect(f.asks).toEqual([]);
      expect(vendor.submissions).toEqual(['Read README.md']);
    } finally {
      vendor.dispose?.();
    }
  });

  it('once, after the Home knows the Session ended, for the Session that has one', async () => {
    const f = await computer({ waiting: { active: true, messages: [message('first'), message('second')] },
      quiet: { active: true, messages: [] } });
    await f.connect();
    expect(f.asks).toEqual(['waiting/first as owner']);
    expect(await f.keepsMarker('waiting')).toBe(false);
    await f.connect();
    expect(f.asks).toHaveLength(1);
  });

  it('as the guest whose Session it is, and not without that guest\'s sign-in', async () => {
    const guestSession = () => ({ guests: { active: true, messages: [message('theirs', 10, 'guest')] } });
    // The owner's own choice never decides for a guest.
    const signedIn = await computer(guestSession(), { ownPolicy: async () => 'manual' });
    await signedIn.connect();
    expect(signedIn.asks).toEqual(['guests/theirs as guest']);
    await retire!();
    const signedOut = await computer(guestSession(), { guestSignedOut: true });
    await signedOut.connect();
    expect(signedOut.asks).toEqual([]);
    expect(await signedOut.keepsMarker('guests')).toBe(false);
  });

  it('never as the owner of the computer for a guest Session that left no sign-in here', async () => {
    const f = await computer({ guests: { active: true, guestWithoutSignIn: true, messages: [message('theirs')] } });
    await f.connect();
    expect(f.asks).toEqual([]);
    expect(await f.keepsMarker('guests')).toBe(false);
  });

  it.each([{ who: 'the owner', owner: 'owner' }, { who: 'a guest', owner: 'guest' }])('never when $who chose Never automatically', async ({ owner }) => {
    const f = await computer({ mine: { active: true, messages: [message('held', 10, owner)] } },
      owner === 'guest' ? { guestPolicy: 'manual' } : { ownPolicy: async () => 'manual' });
    await f.connect();
    expect(f.asks).toEqual([]);
    expect(await f.keepsMarker('mine')).toBe(false);
  });

  it('only for messages sent while the Session looked running, when the Home ended it earlier', async () => {
    const f = await computer({
      before: { active: false, connectionEndedAt: 20, messages: [message('sent-while-running', 10), message('sent-later', 30)] },
      after: { active: false, connectionEndedAt: 20, messages: [message('sent-to-a-stopped-session', 30)] },
      cleanly: { active: false, messages: [message('sent-to-an-ended-session', 30)] },
    });
    await f.connect();
    expect(f.asks).toEqual(['before/sent-while-running as owner']);
    for (const sessionId of ['before', 'after', 'cleanly']) expect(await f.keepsMarker(sessionId)).toBe(false);
  });

  it('after the settings arrive, however late', async () => {
    const policy = createDeferred<string>();
    const f = await computer({ waiting: { active: true, messages: [message('first')] } }, { ownPolicy: () => policy.promise });
    const connecting = f.connect();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(f.asks).toEqual([]);
    policy.resolve('online_only');
    await connecting;
    expect(f.asks).toEqual(['waiting/first as owner']);
  });

  it.each(['settings', 'ask'] as const)('again at the next connect when the %s failed', async failing => {
    let failed = true;
    const f = await computer({ waiting: { active: true, messages: [message('first')] } }, {
      ownPolicy: async () => { if (failing === 'settings' && failed) throw new Error('Home is unavailable'); return 'online_only'; },
      refuseAsk: () => failing === 'ask' && failed });
    await f.connect();
    expect(f.asks).toEqual([]);
    expect(await f.keepsMarker('waiting')).toBe(true);
    failed = false;
    await f.connect();
    expect(f.asks).toEqual(['waiting/first as owner']);
    expect(await f.keepsMarker('waiting')).toBe(false);
  });

  it('not for a Session that runs again or is being started again', async () => {
    const f = await computer({ runs: { active: true, messages: [message('one')] }, respawns: { active: true, messages: [message('two')] } },
      { running: sessionId => sessionId === 'runs', respawning: sessionId => sessionId === 'respawns' });
    await f.connect();
    expect(f.asks).toEqual([]);
  });
});
