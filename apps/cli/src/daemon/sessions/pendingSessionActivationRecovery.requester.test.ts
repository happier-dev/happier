import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { decodeStoredCredentials } from '@/persistence';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { sealSessionRequesterBootstrapRpcRequestV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify, { type FastifyInstance } from 'fastify';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { SessionInputMachineTargetV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCompactSessionListQueryResponseFixture, createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createRequesterSessionCredentialCustody, createRequesterSessionRuntimeContextResolver, resolveRequesterSessionBootstrap,
  resolveRequesterSessionBootstrapFromCustody,
  listRequesterSessionCredentialBindings, readRequesterSessionExecutionCustodyForHost, type RequesterSessionRuntimeContext, type RequesterSessionMachineAdmissionBoundary } from '../sessionEncryption/requesterSessionCredentials';
import { activateRequesterPendingSession, readRequesterPendingSessionActivation, settleRequesterPendingSessionPreparationRefusal } from './pendingSessionActivationRecovery';
import type { PendingSessionActivationInput } from './pendingSessionActivationRecovery';
import { activatePendingInactiveSession } from './activatePendingInactiveSession';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt, type BootstrapMachineSyncRuntimeParams } from '../machine/bootstrapMachineSyncRuntime';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createDeferred } from '@/testkit/async/deferred';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { createDaemonServerWorkBudget, createDaemonServerWorkScheduler } from '../serverWork';

const attribution = { serverId: 'local-bob-home-profile', accountId: 'bob', machineId: 'alice-machine', installationId: 'alice-installation' };
const target = SessionInputMachineTargetV1Schema.parse({ homeId: 'srv_requester_home', accountId: attribution.accountId, machineId: attribution.machineId,
  installationId: attribution.installationId, sessionId: 'bob-session' });
const origin = 'http://bob-home.test';
let app: FastifyInstance | undefined;
let directory: string | undefined;
let restore: (() => void) | undefined;
let currentnessChannel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | undefined;
let requesterBootstrap: Awaited<ReturnType<typeof resolveRequesterSessionBootstrap>>;
afterEach(async () => {
  await requesterBootstrap?.dispose(); requesterBootstrap = null;
  await currentnessChannel?.close(); currentnessChannel = undefined;
  vi.restoreAllMocks();
  restore?.(); restore = undefined;
  await app?.close(); app = undefined;
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

describe('requester pending reconnect through protected custody and the Home network boundary', () => {
  it('recovers an exact retained requester target and settles cold refusals without re-admitting an existing lifetime', async () => {
    directory = await mkdtemp(join(tmpdir(), 'requester-pending-reconnect-'));
    const credentials = { token: 'bob-private', encryption: null } as const;
    const seedCustody = () => createRequesterSessionCredentialCustody({ happyHomeDir: directory!,
      sessionId: target.sessionId, attribution, credentials, homeServerIdentityId: target.homeId });
    await seedCustody();
    const discovery = await listRequesterSessionCredentialBindings({ happyHomeDir: directory,
      serverId: attribution.serverId, machineId: attribution.machineId, installationId: attribution.installationId });
    expect(discovery).toEqual({ status: 'ready', bindings: [{ sessionId: target.sessionId, attribution }] });
    app = fastify();
    const keyPair = installationKeyPairFixture();
    let grant = true;
    let signedAdmissionAvailable = true;
    let interruptSignedAdmission = false;
    let interruptedReads = 0;
    let pendingAuthorizationStatus: 'waiting' | 'failed' | null = 'waiting';
    let receiptTarget = target;
    let observedHomeId = target.homeId;
    let sessionStatus = 200;
    let invalidSessionResponse = false;
    let nextSessionRead: (() => void) | undefined;
    let acceptFailureReport = false;
    const reports: unknown[] = [];
    const acceptedReports: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      expect(String(input)).toBe(`${origin}/v1/features`);
      return new Response(JSON.stringify(FeaturesResponseSchema.parse({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: observedHomeId } } })), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
    });
    const reads: Array<{ path: string; bearer: string | undefined }> = [];
    app.addHook('onRequest', async request => { reads.push({ path: request.url, bearer: request.headers.authorization }); });
    app.get('/v1/account/profile', async () => ({ id: 'bob' }));
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v2/sessions', async () => ({ sessions: [], hasNext: false, nextCursor: null }));
    app.get('/v1/machines/alice-machine', async (_request, reply) => grant ? { machine: {
      id: attribution.machineId, installationId: attribution.installationId,
      metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 1,
      access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
    } } : reply.code(403).send({ kind: 'refused', code: 'access_denied' }));
    app.post('/v1/machines/alice-machine/admission/verify', async (request, reply) => {
      const body = request.body as { context: SocketRpcMachineAdmissionContextV1;
        purpose: { kind: 'requester_session_currentness'; sessionId: string };
        proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
      const valid = body.purpose?.kind === 'requester_session_currentness' && body.purpose.sessionId === target.sessionId
        && verifyMachineInstallationProof({ publicKey: keyPair.publicKey, proof: body.proof,
        payload: { version: 1, accountId: 'alice', machineId: attribution.machineId,
          installationId: attribution.installationId, rpcAdmission: { context: body.context, purpose: body.purpose } } });
      if (valid && interruptSignedAdmission) {
        interruptedReads += 1;
        return reply.code(502).send('Home startup in progress');
      }
      return valid && grant && signedAdmissionAvailable ? { v: 1, ok: true } : reply.code(403).send({ error: 'access_denied' });
    });
    app.get('/v1/access-keys/bob-session/alice-machine', async () => ({ accessKey: { id: 'exact-existing-tuple' } }));
    app.get('/v2/sessions/bob-session/pending', async () => ({ pending: [{ localId: 'input-1', messageRole: 'user',
      status: 'queued', deliveryState: null, requestedAction: { v: 1, kind: 'send_now' } }] }));
    app.post('/v2/sessions/bob-session/pending/activation/fail', async request => {
      reports.push(request.body);
      const stamp = request.body as { requestId: string; requestedAt: number };
      // Mirror the Home's atomic exact waiting-stamp transition. Concurrent
      // same-stamp attempts can succeed only once, as updateMany does there.
      const didFail = acceptFailureReport && pendingAuthorizationStatus === 'waiting'
        && stamp.requestId === 'input-1' && stamp.requestedAt === 12;
      if (didFail) { pendingAuthorizationStatus = 'failed'; acceptedReports.push(request.body); }
      return { ok: true, didFail };
    });
    app.get('/v2/sessions/bob-session', async (_request, reply) => {
      const status = sessionStatus;
      const invalid = invalidSessionResponse;
      const afterRead = nextSessionRead; nextSessionRead = undefined; afterRead?.();
      return status !== 200 ? reply.code(status).send({ error: 'private-Session-refusal' })
        : invalid ? { session: { id: target.sessionId } } : ({ session: createSessionRecordFixture({ id: target.sessionId,
      encryptionMode: 'plain', metadata: JSON.stringify({ machineId: attribution.machineId, path: '/workspace',
        flavor: 'codex', codexSessionId: 'native-bob-session', backendTarget: { kind: 'builtInAgent', agentId: 'codex' } }),
      dataEncryptionKey: null, share: null, pendingCount: 1, pendingVersion: 9,
      // The Home leaves the field out when nothing waits for this Session.
      ...(pendingAuthorizationStatus === null ? {} : { pendingActivationAuthorization: pendingAuthorizationStatus === 'waiting'
        ? { status: 'waiting', requestId: 'input-1', requestedAt: 12, admittedTarget: receiptTarget }
        : { status: 'failed', requestId: 'input-1', requestedAt: 12, admittedTarget: receiptTarget, failureCode: 'runtime_start_failed' } }),
    }) }); });
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin });
    currentnessChannel = await createRequesterCurrentnessSocketHarness();
    const boundary: RequesterSessionMachineAdmissionBoundary = { machineId: attribution.machineId, daemonToken: 'alice-daemon',
      isHomeCurrent: () => true, readInstallation: () => ({ installationId: attribution.installationId, privateKey: keyPair.secretKey }) };
    const bootstrap = await resolveRequesterSessionBootstrap({ happyHomeDir: directory, sessionId: target.sessionId,
      attribution, serverHttpBaseUrl: origin, machineAdmissionBoundary: boundary });
    requesterBootstrap = bootstrap;
    expect(bootstrap).not.toBeNull();
    if (!bootstrap) throw new Error('Missing real requester bootstrap');
    const resolveCurrentMachineExecutionOriginContext = createCurrentMachineExecutionOriginContextResolver({ serverUrl: origin,
      resolveCurrentMachineId: () => boundary.machineId });
    const recovery = { sessionId: target.sessionId, bootstrap, resolveCurrentMachineExecutionOriginContext };
    expect(await readRequesterPendingSessionActivation(recovery)).toMatchObject({
      sessionId: target.sessionId, target, requestId: 'input-1', requestedAt: 12, pendingVersion: 9, source: 'scan',
    });
    const spawned: SpawnSessionOptions[] = [];
    // The process launch is the boundary; private reads, metadata decoding and target admission stay real.
    const activation = { credentials, requester: bootstrap, expectedTarget: target, machineId: attribution.machineId,
      resolveCurrentMachineExecutionOriginContext,
      sessionId: target.sessionId, requestId: 'input-1', pendingVersion: 9,
      spawnSessionForInternalResume: async (options: SpawnSessionOptions) => { spawned.push(options); return { type: 'success' as const, sessionId: target.sessionId }; } };
    expect(await activatePendingInactiveSession(activation)).toEqual({ status: 'activated' });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]).toMatchObject({ existingSessionId: target.sessionId, machineId: attribution.machineId,
      requesterWorkAttributionV1: attribution, executionAuthorization: { requestId: 'input-1', requestedAt: 12 } });
    const defaultRefusedSessions: string[] = [];
    const defaultRejected: unknown[] = [];
    const createResolveRuntime = (machineAdmissionBoundary = boundary) => createRequesterSessionRuntimeContextResolver({ trackedSessions: new Map(),
      getCreateRuntime: () => async bootstrap => {
        if (!grant) throw new Error('Refused preparation must not construct a runtime');
        return { bootstrap, isCurrent: bootstrap.isCurrent, dispose: bootstrap.dispose } as RequesterSessionRuntimeContext;
      },
      onRecoveryRefused: async refusal => {
        defaultRefusedSessions.push(refusal.sessionId);
        await settleRequesterPendingSessionPreparationRefusal({ refusal,
          onActivationRejected: async event => { defaultRejected.push(event); } });
      },
      recoverBootstrap: input => resolveRequesterSessionBootstrapFromCustody({ happyHomeDir: directory!,
        sessionId: input.sessionId, expectedAttribution: input.attribution, serverId: attribution.serverId,
        serverHttpBaseUrl: origin, machineAdmissionBoundary, signal: input.signal,
        onRecoveryRefused: input.onRecoveryRefused, homeReadConnection: input.homeReadConnection }),
    });
    const resolveRuntime = createResolveRuntime();
    // A reconnect must reach retained requester Pending custody while an
    // unrelated Machine endpoint acknowledgement is still outstanding.
    // Socket acknowledgements are held at the transport boundary; discovery,
    // requester recovery, refusal settlement and HTTP parsing remain real.
    let endpointAck = createDeferred<void>();
    let endpointEntered = createDeferred<void>();
    let onConnect: (() => void | Promise<void>) | undefined;
    const recoveryObservingHome = createDeferred<void>();
    let homeState: ReturnType<HomeReadConnection['read']> = { phase: 'online', lastConnectedAt: 1 };
    const homeListeners = new Set<Parameters<HomeReadConnection['subscribe']>[0]>();
    type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
    const machineTransport = {
      ...createApiMachineTransportFixture(),
      connect: (options: { onConnect?: () => void | Promise<void> }) => { onConnect = options.onConnect; },
      homeReadConnection: {
        read: () => homeState,
        subscribe: (listener: Parameters<HomeReadConnection['subscribe']>[0]) => {
          homeListeners.add(listener);
          listener(homeState);
          recoveryObservingHome.resolve();
          return () => { homeListeners.delete(listener); };
        },
      },
      setRPCHandlers: () => ({ restoreSessionAccountUsageLimitRecovery: async () => {} }), registerLiveStreamRelayRoutes: () => {},
      updateDaemonState: async () => { endpointEntered.resolve(); await endpointAck.promise; return 'published' as const; },
      updateMachineMetadata: async () => 'published' as const,
      requestSessionMessageReplyRecoveryForSession: async () => {},
      listWaitingGuestStarts: async () => [],
      emitExternalSessionTranscriptUpdate: () => {},
      sendMachineLiveStreamRelayEnvelope: () => {},
      getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
    };
    const machineRuntime = await runWithServerHttpBaseUrl(origin, () => bootstrapMachineSyncRuntime({
      cliVersion: 'test', machineId: attribution.machineId,
      machine: { id: attribution.machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
      credentials, preferredHost: 'host',
      happyHomeDir: directory!, happyLibDir: directory!, filesystemAccessPolicy: { kind: 'osUser' },
      takeoverRequested: false, isShuttingDown: () => false,
      createConnectedApiMachine: () => machineTransport as unknown as MachineClient,
      attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
      startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
      spawnSessionForInternalResume: activation.spawnSessionForInternalResume,
      spawnSession: async () => { throw new Error('Pending must use internal resume'); },
      stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
      requesterServerId: attribution.serverId, resolveCurrentMachineExecutionOriginContext,
      readRequesterSessionCredentialBindings: () => listRequesterSessionCredentialBindings({ happyHomeDir: directory!,
        serverId: attribution.serverId, machineId: attribution.machineId, installationId: attribution.installationId }),
      resolveRequesterSessionRuntimeContext: resolveRuntime,
      releaseRequesterSessionRuntimeContext: async context => { await context.dispose(); },
      onActivationRejected: async event => { defaultRejected.push(event); },
      loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
      directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
      connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
      daemonServerWorkScheduler: createDaemonServerWorkScheduler({
        budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }),
      }),
    }));
    let reconnect: Promise<void> | undefined;
    try {
      if (!onConnect) throw new Error('Machine reconnect callback missing');
      interruptSignedAdmission = true;
      homeState = { phase: 'connecting' };
      reconnect = runWithServerHttpBaseUrl(origin, async () => { await onConnect!(); });
      await endpointEntered.promise;
      endpointAck.resolve();
      // Keep requester reads unavailable until recovery has either ended or
      // started waiting on the existing Home readiness signal.
      await Promise.race([reconnect, recoveryObservingHome.promise]);
      expect(interruptedReads).toBeGreaterThan(0);
      expect(spawned).toHaveLength(1);
      interruptSignedAdmission = false;
      homeState = { phase: 'online', lastConnectedAt: 2 };
      for (const listener of homeListeners) listener(homeState);
      // No new hint, Send or runner has arrived when the original Pending start proceeds.
      await vi.waitFor(() => expect(spawned).toHaveLength(2));
      expect(reports).toEqual([]);
      expect(spawned.pop()?.requesterSessionBootstrap?.attribution).toEqual(attribution);

      endpointAck.resolve();
      await reconnect;
      endpointAck = createDeferred<void>();
      endpointEntered = createDeferred<void>();
      acceptFailureReport = true;
      grant = false;
      reconnect = runWithServerHttpBaseUrl(origin, async () => { await onConnect!(); });
      await endpointEntered.promise;
      // A typed cold refusal proves the exact Pending owner ran; just listing
      // bindings or calling a mocked recovery function would not prove this.
      await vi.waitFor(() => expect(acceptedReports).toEqual([
        { requestId: 'input-1', requestedAt: 12, failureCode: 'runtime_start_failed' },
      ]));
      await vi.waitFor(() => expect(defaultRejected).toEqual([
        { sessionId: target.sessionId, reason: 'identity-unavailable', requester: attribution },
      ]));
      expect(spawned).toHaveLength(1);
    } finally {
      endpointAck.resolve();
      await retireMachineSyncRuntimeAttempt(machineRuntime);
      await reconnect;
      grant = true;
    }
    expect(acceptedReports).toEqual([{ requestId: 'input-1', requestedAt: 12, failureCode: 'runtime_start_failed' }]);
    for (const report of reports) expect(report).toEqual({ requestId: 'input-1', requestedAt: 12, failureCode: 'runtime_start_failed' });
    const reconnectDefaultRefusals = [...defaultRefusedSessions];
    reports.length = 0; acceptedReports.length = 0; defaultRejected.length = 0;
    acceptFailureReport = false;
    pendingAuthorizationStatus = 'waiting';
    // A definite Home refusal retires protected custody. Each independent
    // refusal scenario starts with a genuine owner write, not the retired file.
    expect(await listRequesterSessionCredentialBindings({ happyHomeDir: directory,
      serverId: attribution.serverId, machineId: attribution.machineId, installationId: attribution.installationId }))
      .toEqual({ status: 'ready', bindings: [] });
    await seedCustody();
    let hint = { sessionId: target.sessionId, requestId: 'input-1', requestedAt: 12, pendingVersion: 9, source: 'live' as const };
    const rejected: unknown[] = [];
    const settle = () => activateRequesterPendingSession({ machineId: attribution.machineId, binding: { sessionId: target.sessionId, attribution },
      hint, resolveRequesterSessionRuntimeContext: resolveRuntime,
      releaseRequesterSessionRuntimeContext: async context => { await context.dispose(); },
      resolveCurrentMachineExecutionOriginContext, spawnSessionForInternalResume: activation.spawnSessionForInternalResume,
      onActivationRejected: async event => { rejected.push(event); } });
    const refuseOnce = (status = 403) => { sessionStatus = status; nextSessionRead = () => { sessionStatus = 200; }; };
    refuseOnce();
    await settle();
    await settle();
    expect(reports).toEqual([{ requestId: 'input-1', requestedAt: 12, failureCode: 'runtime_start_failed' }]);
    expect(spawned).toHaveLength(1);
    expect(rejected).toEqual([]);
    // The explicit live-hint callback wins over the cold resolver default.
    expect(defaultRefusedSessions).toEqual(reconnectDefaultRefusals);
    reports.length = 0; acceptFailureReport = true;
    await seedCustody();
    refuseOnce(401);
    await settle();
    // The refusal retired the saved sign-in, so a later wake has nothing left to report.
    await settle();
    expect(reports).toHaveLength(1);
    expect(rejected).toEqual([{ sessionId: target.sessionId, reason: 'identity-unavailable', requester: attribution }]);
    expect(spawned).toHaveLength(1);
    reports.length = 0;
    await seedCustody();
    pendingAuthorizationStatus = 'waiting';
    invalidSessionResponse = true;
    nextSessionRead = () => { invalidSessionResponse = false; };
    await settle();
    expect(reports).toEqual([]);
    expect(spawned).toHaveLength(1);
    // Unavailable evidence and cancellation retain waiting custody. Definite
    // refusals report through the owner bearer, even when recovery stays refused.
    reports.length = 0;
    await seedCustody();
    pendingAuthorizationStatus = 'waiting';
    sessionStatus = 503;
    await expect(settle()).rejects.toMatchObject({ code: 'project_requester_home_unavailable', retryable: true });
    expect(await listRequesterSessionCredentialBindings({ happyHomeDir: directory,
      serverId: attribution.serverId, machineId: attribution.machineId, installationId: attribution.installationId }))
      .toEqual({ status: 'ready', bindings: [{ sessionId: target.sessionId, attribution }] });
    sessionStatus = 403;
    await settle();
    expect(reports).toHaveLength(1);
    reports.length = 0;
    sessionStatus = 200;
    await seedCustody();
    pendingAuthorizationStatus = 'waiting';
    invalidSessionResponse = true;
    await settle();
    invalidSessionResponse = false;
    expect(reports).toEqual([]);
    expect(await resolveRuntime(target.sessionId, attribution, AbortSignal.abort(), async () => {
      throw new Error('Cancellation must not settle');
    })).toBeNull();
    const cancelled = new AbortController();
    sessionStatus = 403;
    nextSessionRead = () => { sessionStatus = 200; cancelled.abort(); };
    expect(await resolveRuntime(target.sessionId, attribution, cancelled.signal, async () => {
      throw new Error('In-flight cancellation must not settle');
    })).toBeNull();
    await seedCustody();
    pendingAuthorizationStatus = 'waiting';
    const reconnectCancelled = new AbortController();
    sessionStatus = 403;
    nextSessionRead = () => {
      sessionStatus = 200;
      // The first read refuses cold recovery. Cancellation happens during the
      // subsequent real HTTP read which obtains the reconnect failure stamp.
      nextSessionRead = () => { reconnectCancelled.abort(); };
    };
    await activateRequesterPendingSession({ machineId: attribution.machineId,
      binding: { sessionId: target.sessionId, attribution },
      resolveRequesterSessionRuntimeContext: createResolveRuntime({ ...boundary, signal: reconnectCancelled.signal }),
      releaseRequesterSessionRuntimeContext: async context => { await context.dispose(); },
      resolveCurrentMachineExecutionOriginContext,
      spawnSessionForInternalResume: activation.spawnSessionForInternalResume });
    expect(reconnectCancelled.signal.aborted).toBe(true);
    expect(reports).toEqual([]);
    await seedCustody();
    pendingAuthorizationStatus = 'waiting';
    receiptTarget = { ...target, installationId: 'stale-installation' };
    refuseOnce(); await settle();
    expect(reports).toHaveLength(1);
    reports.length = 0;
    receiptTarget = target;
    await seedCustody();
    pendingAuthorizationStatus = 'waiting';
    sessionStatus = 403; nextSessionRead = () => { sessionStatus = 200; grant = false; };
    await settle();
    expect(reports).toHaveLength(1);
    reports.length = 0;
    grant = true;
    await seedCustody();
    pendingAuthorizationStatus = 'waiting';
    hint = { ...hint, requestedAt: 11 };
    const rejectionCount = rejected.length;
    refuseOnce(); await settle();
    hint = { ...hint, requestedAt: 12 };
    expect(reports).toEqual([{ requestId: 'input-1', requestedAt: 11, failureCode: 'runtime_start_failed' }]);
    expect(rejected).toHaveLength(rejectionCount);
    expect(defaultRefusedSessions).toEqual(reconnectDefaultRefusals);
    expect(defaultRejected).toEqual([]);
    // Cold active/non-Pending recovery must not invent a Pending transition.
    reports.length = 0;
    pendingAuthorizationStatus = null;
    await seedCustody();
    grant = false;
    expect(await resolveRuntime(target.sessionId, attribution)).toBeNull();
    expect(reports).toEqual([]);
    expect(defaultRejected).toEqual([]);
    expect(await listRequesterSessionCredentialBindings({ happyHomeDir: directory,
      serverId: attribution.serverId, machineId: attribution.machineId, installationId: attribution.installationId }))
      .toEqual({ status: 'ready', bindings: [] });
    // The Home's stamped state owner refuses an already settled request.
    pendingAuthorizationStatus = 'failed';
    grant = true;
    await seedCustody();
    refuseOnce();
    expect(await resolveRuntime(target.sessionId, attribution)).toBeNull();
    expect(reports).toEqual([{ requestId: 'input-1', requestedAt: 12, failureCode: 'runtime_start_failed' }]);
    expect(defaultRejected).toEqual([]);
    // A null signed admission is unavailable support, not Machine withdrawal.
    reports.length = 0;
    pendingAuthorizationStatus = 'waiting';
    signedAdmissionAvailable = false;
    await seedCustody();
    expect(await resolveRuntime(target.sessionId, attribution)).toBeNull();
    expect(reports).toEqual([]);
    expect(defaultRejected).toEqual([]);
    expect(await listRequesterSessionCredentialBindings({ happyHomeDir: directory,
      serverId: attribution.serverId, machineId: attribution.machineId, installationId: attribution.installationId }))
      .toEqual({ status: 'ready', bindings: [{ sessionId: target.sessionId, attribution }] });
    signedAdmissionAvailable = true;
    observedHomeId = 'srv_replacement_home';
    expect(await readRequesterPendingSessionActivation(recovery)).toBeNull();
    expect(await activatePendingInactiveSession(activation)).toEqual({ status: 'not-needed', reason: 'authorization-stale' });
    observedHomeId = target.homeId;
    receiptTarget = { ...target, installationId: 'replacement' };
    expect(await readRequesterPendingSessionActivation(recovery)).toBeNull();
    expect(await activatePendingInactiveSession(activation)).toEqual({ status: 'not-needed', reason: 'authorization-stale' });
    receiptTarget = target;
    grant = false;
    expect(await readRequesterPendingSessionActivation(recovery)).toMatchObject({ sessionId: target.sessionId, target });
    expect(await activatePendingInactiveSession(activation)).toEqual({ status: 'activated' });
    expect(spawned).toHaveLength(2);
    expect(reads.filter(read => !read.path.endsWith('/admission/verify')).every(read => read.bearer === 'Bearer bob-private')).toBe(true);
    expect(reads.filter(read => read.path.endsWith('/admission/verify')).every(read => read.bearer === 'Bearer alice-daemon')).toBe(true);
  });
});

describe('first catalogue Bot prompt on the requester’s own computer', () => {
  it.each([
    { name: 'durable hint uses the admitted sign-in', source: 'changes', retained: false },
    { name: 'durable hint uses the retained requester sign-in', source: 'changes', retained: true },
    { name: 'reconnect uses the admitted sign-in', source: 'reconnect', retained: false },
    { name: 'durable hint starts an own Session with an ended handover', source: 'changes', retained: false, ended: true },
    { name: 'reconnect starts an own Session with an ended handover', source: 'reconnect', retained: false, ended: true },
    { name: 'runner exit starts an own Session with an ended handover', source: 'exit', retained: false, ended: true },
    { name: 'runner exit starts an own Session with an ended retained sign-in', source: 'exit', retained: true, ended: true },
    { name: 'runner exit leaves another Account’s Session waiting after sign-out', source: 'exit', retained: false, ended: true, otherAccount: true },
    { name: 'durable hint retries when the handover lookup is unavailable', source: 'changes', retained: false, lookupUnavailable: true },
  ] satisfies ReadonlyArray<{
    name: string;
    source: 'changes' | 'reconnect' | 'exit';
    retained: boolean;
    ended?: boolean;
    otherAccount?: boolean;
    lookupUnavailable?: boolean;
  }>)('$name', async ({ source, retained, ended, otherAccount, lookupUnavailable }) => {
    directory = await mkdtemp(join(tmpdir(), 'catalogue-bot-pending-'));
    const happyHomeDir = directory;
    const installation = await readOrCreateInstallationIdentity();
    const accountId = otherAccount ? 'alice' : attribution.accountId;
    const catalogueAttribution = { ...attribution, accountId, installationId: installation.installationId };
    const catalogueTarget = { ...target, accountId, installationId: installation.installationId };
    const installed = decodeStoredCredentials({ token: 'e30.eyJzdWIiOiJib2IifQ.installed' })!;
    const requester = decodeStoredCredentials({
      token: otherAccount ? 'e30.eyJzdWIiOiJhbGljZSJ9.requester' : 'e30.eyJzdWIiOiJib2IifQ.requester',
    })!;
    const scope = { happyHomeDir, sessionId: catalogueTarget.sessionId, attribution: catalogueAttribution, homeServerIdentityId: catalogueTarget.homeId };
    const persistRequester = () => createRequesterSessionCredentialCustody({ ...scope, credentials: requester });
    if (retained) await persistRequester();
    const sealed = sealSessionRequesterBootstrapRpcRequestV1({ installationId: catalogueAttribution.installationId,
      ...await readOwnInstallationRecipient(installation), randomBytes: tweetnacl.randomBytes,
      request: { kind: 'requester_session_bootstrap_v1',
        input: { executionTarget: { serverId: catalogueAttribution.serverId, machineId: catalogueAttribution.machineId },
          directory: { kind: 'path', path: happyHomeDir },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        requesterBootstrap: { v: 1, disposition: 'ordinary_requester', credentials: { token: requester.token },
          sessionId: catalogueTarget.sessionId, sessionCreationDisposition: 'created' } } });
    const descriptor = { target: catalogueTarget, requestId: 'input-1', requesterBootstrap: sealed.requesterBootstrap };
    const authorization = { status: 'waiting' as const, requestId: 'input-1', requestedAt: 12 };
    const row = { ...createSessionNotificationContextFixture(catalogueTarget.sessionId), active: false, encryptionMode: 'plain' as const,
      pendingActivationAuthorization: authorization, pendingCount: 1, pendingVersion: 9,
      metadata: JSON.stringify({ machineId: catalogueAttribution.machineId, path: happyHomeDir, flavor: 'codex',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' } }) };
    app = fastify();
    let settlementAttempts = 0;
    let installedDetailReads = 0;
    const measureRequesterHandoff = source === 'changes' && retained && !ended;
    const requesterActivationReads: string[] = [];
    const finalSessionRead = createDeferred<void>();
    const releaseFinalSessionRead = createDeferred<void>();
    app.addHook('onRequest', async (request, reply) => {
      const sessionPath = '/v2/sessions/bob-session';
      const path = request.url.split('?')[0];
      if (path === sessionPath && request.headers.authorization === `Bearer ${installed.token}`) {
        installedDetailReads += 1;
        if (otherAccount) return reply.code(404).send({ error: 'Session not found' });
      }
      if (ended && request.headers.authorization === `Bearer ${requester.token}`) {
        if (path === sessionPath || path === `${sessionPath}/pending/activation/fail`) settlementAttempts += 1;
        return reply.code(401).send({ error: 'Invalid authentication token', code: 'invalid_token' });
      }
    });
    const rejected: unknown[] = [];
    const onActivationRejected = async (event: unknown) => { rejected.push(event); };
    app.get('/v1/account/profile', async () => ({ id: catalogueTarget.accountId }));
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    app.get('/v2/sessions', async () => createCompactSessionListQueryResponseFixture({ sessions: [row],
      nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }));
    app.get('/v2/sessions/bob-session', async request => {
      const purpose = request.headers['x-happier-request-purpose'];
      if (measureRequesterHandoff && request.headers.authorization === `Bearer ${requester.token}`
        && (purpose === 'session-detail:session-control' || purpose === 'session-detail:manual-recovery')) {
        const afterPending = requesterActivationReads.includes('pending');
        requesterActivationReads.push(afterPending ? 'session after pending' : 'session before pending');
        if (afterPending) {
          finalSessionRead.resolve();
          await releaseFinalSessionRead.promise;
        }
      }
      return { session: { ...row, pendingActivationAuthorization: { ...authorization, admittedTarget: catalogueTarget } } };
    });
    app.post('/v2/sessions/bob-session/pending/activation/fail', async () => ({ ok: true, didFail: true }));
    app.get('/v1/machines/alice-machine', async () => ({ machine: { id: catalogueTarget.machineId, installationId: catalogueTarget.installationId,
      metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 1,
      access: { custodian: { accountId: catalogueTarget.accountId, displayName: 'Bob' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    } }));
    app.get('/v1/access-keys/bob-session/alice-machine', async () => ({ accessKey: { id: 'existing-owner-key' } }));
    app.post('/v1/machines/alice-machine/admission/verify', async (request, reply) => {
      const body = request.body as { context: SocketRpcMachineAdmissionContextV1;
        purpose: { kind: 'requester_session_currentness'; sessionId: string };
        proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
      const valid = body.purpose.sessionId === catalogueTarget.sessionId
        && verifyMachineInstallationProof({ publicKey: decodeBase64(readInstallationMlDsa65PublicKey(installation), 'base64url'), proof: body.proof,
          payload: { version: 1, accountId: catalogueTarget.accountId, machineId: catalogueTarget.machineId,
            installationId: catalogueTarget.installationId, rpcAdmission: { context: body.context, purpose: body.purpose } } });
      return valid ? { v: 1, ok: true } : reply.code(403).send({ error: 'access_denied' });
    });
    app.get('/v2/sessions/bob-session/pending', async () => {
      if (measureRequesterHandoff) requesterActivationReads.push('pending');
      return { pending: [{ localId: descriptor.requestId, messageRole: 'user',
        requestedAction: { v: 1, kind: 'send_now' }, deliveryStatus: { status: 'queued' } }] };
    });
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin });
    currentnessChannel = await createRequesterCurrentnessSocketHarness();
    const boundary: RequesterSessionMachineAdmissionBoundary = { machineId: catalogueTarget.machineId, daemonToken: installed.token,
      isHomeCurrent: () => true, getObservedServerIdentityId: () => catalogueTarget.homeId,
      readInstallation: () => ({ installationId: catalogueTarget.installationId, privateKey: installation.privateKey }) };
    const resolveRuntime = createRequesterSessionRuntimeContextResolver({ trackedSessions: new Map(),
      // The Agent boundary only needs the real recovered bootstrap and its lifetime.
      getCreateRuntime: () => async bootstrap => ({
        bootstrap, isCurrent: bootstrap.isCurrent, dispose: bootstrap.dispose,
      } as RequesterSessionRuntimeContext),
      onRecoveryRefused: async refusal => {
        await settleRequesterPendingSessionPreparationRefusal({ refusal, onActivationRejected });
      },
      recoverBootstrap: input => resolveRequesterSessionBootstrapFromCustody({ ...scope, serverId: catalogueAttribution.serverId,
        expectedAttribution: input.attribution, readInstalledAccountCredentials: async () => installed, serverHttpBaseUrl: origin, machineAdmissionBoundary: boundary,
        pendingBootstrap: input.pendingBootstrap, signal: input.signal, onRecoveryRefused: input.onRecoveryRefused }),
    });
    let descriptorConsumed = false;
    const hasHandover = !(source === 'exit' && retained);
    let onHint: ((hint: PendingSessionActivationInput) => void | Promise<void>) | undefined;
    let onConnect: (() => void | Promise<void>) | undefined;
    type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
    const transport = {
      ...createApiMachineTransportFixture(),
      connect: (options: { onConnect?: typeof onConnect }) => { onConnect = options.onConnect; },
      onPendingSessionActivationHint: (listener: NonNullable<typeof onHint>) => { onHint = listener; return () => {}; },
      listPendingRequesterSessionBootstraps: async () => {
        if (lookupUnavailable) throw new Error('Pending requester handover lookup disconnected');
        return !hasHandover || descriptorConsumed ? [] : [descriptor];
      },
      listWaitingGuestStarts: async () => [],
      requestSessionMessageReplyRecoveryForSession: async () => {},
      getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
      consumePendingRequesterSessionBootstrap: async () => {
        expect(await readRequesterSessionExecutionCustodyForHost({ ...scope, credentials: requester })).toBe('retained');
        descriptorConsumed = true;
      },
      setRPCHandlers: () => ({ restoreSessionAccountUsageLimitRecovery: async () => {} }),
      updateDaemonState: async () => 'published' as const,
      updateMachineMetadata: async () => 'published' as const,
    };
    const launchSignIns: string[] = [];
    const replies: string[] = [];
    const runtime = await runWithServerHttpBaseUrl(origin, () => bootstrapMachineSyncRuntime({
      cliVersion: 'test', machineId: catalogueTarget.machineId,
      machine: { id: catalogueTarget.machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
      credentials: installed, preferredHost: 'host', happyHomeDir, happyLibDir: happyHomeDir, filesystemAccessPolicy: { kind: 'osUser' },
      takeoverRequested: false, isShuttingDown: () => false,
      createConnectedApiMachine: () => transport as unknown as MachineClient,
      attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
      startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
      spawnSessionForInternalResume: async options => {
        expect(options.existingSessionId).toBe(catalogueTarget.sessionId);
        const runningCredentials = options.requesterSessionBootstrap?.credentials ?? installed;
        const admitted = runningCredentials.token === requester.token;
        launchSignIns.push(admitted ? 'requester' : 'installed');
        // If the installed runner got ahead of the handover, publish the
        // real custody record before its first Agent/MCP call.
        if (!admitted && !retained && !ended && !lookupUnavailable) await persistRequester();
        // Compare the stored sign-in projection without the private runtime scope.
        const launchSignIn = decodeStoredCredentials({ token: runningCredentials.token })!;
        if (await readRequesterSessionExecutionCustodyForHost({ ...scope, credentials: launchSignIn }) === 'retained') {
          replies.push('first prompt answered');
        }
        return { type: 'success', sessionId: catalogueTarget.sessionId };
      },
      spawnSession: async () => { throw new Error('Pending must use internal resume'); },
      stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => replies.length > 0,
      requesterServerId: catalogueAttribution.serverId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: catalogueTarget.homeId, machineId: catalogueTarget.machineId }),
      readRequesterSessionCredentialBindings: () => listRequesterSessionCredentialBindings({ ...scope,
        serverId: catalogueAttribution.serverId, machineId: catalogueTarget.machineId, installationId: catalogueTarget.installationId }),
      resolveRequesterSessionRuntimeContext: resolveRuntime,
      onActivationRejected,
      releaseRequesterSessionRuntimeContext: async context => { await context.dispose(); },
      loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
      directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
      connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
      daemonServerWorkScheduler: createDaemonServerWorkScheduler({
        budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }),
      }),
    }));
    try {
      const activate = () => runWithServerHttpBaseUrl(origin, async () => {
        if (source === 'exit') {
          await runtime.recoverWaitingSessionStart(catalogueTarget.sessionId);
        } else if (source === 'reconnect') {
          if (!onConnect) throw new Error('Missing connect callback');
          await onConnect();
        } else {
          if (!onHint) throw new Error('Missing Pending hint callback');
          await onHint({ sessionId: catalogueTarget.sessionId, requestId: descriptor.requestId, pendingVersion: 9, source });
        }
      });
      if (lookupUnavailable) {
        await expect(activate()).rejects.toThrow('Pending requester handover lookup disconnected');
        expect(launchSignIns).toEqual([]);
        return;
      }
      if (measureRequesterHandoff) {
        const activation = activate();
        try {
          await Promise.race([finalSessionRead.promise, activation]);
          expect(launchSignIns).toEqual([]);
          expect(requesterActivationReads).toEqual(['session before pending', 'pending', 'pending', 'session after pending']);
        } finally {
          releaseFinalSessionRead.resolve();
          await activation;
        }
      } else {
        await activate();
      }
      if (ended) {
        expect(launchSignIns).toEqual(otherAccount ? [] : ['installed']);
        expect(settlementAttempts).toBe(1);
        expect(rejected).toEqual([]);
        if (otherAccount) expect(installedDetailReads).toBe(0);
        return;
      }
      expect(launchSignIns).toEqual(['requester']);
      expect(replies).toEqual(['first prompt answered']);
      expect(descriptorConsumed).toBe(true);
      // The same disk reader still rejects credentials for another Account.
      const otherScope = { ...scope, attribution: { ...catalogueAttribution, accountId: 'another-account' } };
      const otherCredentials = decodeStoredCredentials({ token: 'other-private' })!;
      await expect(createRequesterSessionCredentialCustody({ ...otherScope, credentials: otherCredentials }))
        .rejects.toThrow('requester_session_custody_mismatch');
      const other = { ...otherScope, sessionId: 'other-account-session' };
      await createRequesterSessionCredentialCustody({ ...other, credentials: otherCredentials });
      expect(await readRequesterSessionExecutionCustodyForHost({ ...other, credentials: installed })).toBe('unavailable');
    } finally { await retireMachineSyncRuntimeAttempt(runtime); }
  });
});
