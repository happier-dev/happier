import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fastify from 'fastify';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol';
import { StoredSessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { SessionLookupByTagsRequestV2Schema, V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { commitDaemonLaunchSession } from '../spawn/commitDaemonLaunchSession';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createServerUrlServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createDeferred } from '@/testkit/async/deferred';
import { createAccountEncryptionCurrentnessFixture, createCompactSessionListQueryResponseFixture,
  createPlainSessionFixture, createSessionNotificationContextFixture, createSessionReadBatchResponseFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { bindProcessLogger, Logger } from '@/ui/logger';
import { createManagedServiceDurabilityOwner, observeManagedServiceProcessStartIdentity } from '@/plugins/runtime/invocation/services/managedServiceDurability';
import { startAutomationWorker } from '../automation/automationWorker';
import { acquireSessionRunnerLock } from '../sessionRunnerLock';
import { updateSessionMarkerActiveTurn, writeSessionMarker } from '../sessionRegistry';
import type { TrackedSession } from '../types';
import { createDaemonTransferRuntimeState, createDaemonTransferRuntimeStatePublisher } from '../transferRuntimeState';
import { createDaemonServerWorkBudget, createDaemonServerWorkScheduler } from '../serverWork';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt, type BootstrapMachineSyncRuntimeParams } from './bootstrapMachineSyncRuntime';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';

describe('Pending recovery after Machine endpoint publication', () => {
  it.each(['enabled', 'disabled', 'retired during acceptor startup'] as const)(
    'handles a late Home features answer when peer mediation is %s', async mode => {
    await withConfiguredDaemonTestHome({ prefix: 'peer-features-recovery-' }, async ({ homeDir }) => {
      const home = fastify();
      const releaseFeatures = createDeferred<void>();
      const featuresRequested = createDeferred<void>();
      let available = false;
      let featureRequests = 0;
      home.get('/v1/features', async (_request, reply) => {
        featureRequests++;
        if (!available) return reply.code(503).send({});
        featuresRequested.resolve();
        await releaseFeatures.promise;
        if (mode === 'disabled') return FeaturesResponseSchema.parse({ features: { machines: { enabled: false } }, capabilities: {} });
        return FeaturesResponseSchema.parse({
          features: { machines: { enabled: true, rpc: { enabled: true, directPeer: { enabled: true } },
            tunnel: { enabled: true, serverRouted: { enabled: true } } } },
          capabilities: { machines: { peerMediation: { grantSigningKeys: [{
            keyId: 'home-key', publicKey: 'A'.repeat(43), expiresAt: null,
          }] } } },
        });
      });
      const origin = await home.listen({ host: '127.0.0.1', port: 0 });
      const featureStore = createServerUrlServerFeaturesSnapshotStore({ serverUrl: origin });
      type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
      const fixture = createApiMachineTransportFixture();
      const connect = vi.fn<MachineClient['connect']>();
      const closeRelay = vi.fn();
      fixture.onPeerTcpTunnelRelayEnvelope.mockReturnValue(closeRelay);
      const endpoint = { endpointId: 'a'.repeat(64), directAddresses: ['127.0.0.1:7777'] };
      const releaseAcceptor = createDeferred<void>();
      const acceptor = vi.fn(async () => {
        if (mode === 'retired during acceptor startup') await releaseAcceptor.promise;
      });
      const stopAcceptor = vi.fn(async () => {});
      let publishedEndpoint: unknown;
      const transport = {
        ...fixture,
        connect,
        setRPCHandlers: () => ({}),
        registerLiveStreamRelayRoutes: () => {},
        getPeerMediationMachineRpcHandlerManager: () => fixture.getMachineRoleRpcHandlerManager(),
        updateDaemonState: async (reduce: Parameters<MachineClient['updateDaemonState']>[0]) => {
          publishedEndpoint = reduce({ status: 'running' })?.peerMediation?.iroh?.endpoint;
          return 'published' as const;
        },
        updateMachineMetadata: async () => 'published' as const,
      };
      const machineId = 'peer-features-recovery';
      let runtime: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
      let connecting: Promise<unknown> | undefined;
      try {
        expect(await featureStore.refresh()).toMatchObject({ status: 'error' });
        runtime = await runWithServerHttpBaseUrl(origin, () => bootstrapMachineSyncRuntime({
          getServerFeaturesSnapshot: featureStore.getSnapshot,
          subscribeServerFeaturesSnapshot: featureStore.subscribe,
          cliVersion: 'test', machineId,
          machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
          preferredHost: 'host', happyHomeDir: homeDir, happyLibDir: homeDir, filesystemAccessPolicy: { kind: 'osUser' },
          takeoverRequested: false, isShuttingDown: () => false,
          createConnectedApiMachine: () => transport as unknown as MachineClient,
          attachTransferRuntimeStatePublisher: async () => {},
          startAutomationWorkerForMachine: () => null, startMemoryWorkerForMachine: async () => null,
          startVoiceInferenceWorkerForMachine: async () => null,
          spawnSessionForInternalResume: async () => ({ type: 'success', sessionId: 'unused' }),
          spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
          stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
          loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
          directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
          connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
          daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
          onMachineConnectionOnline: async () => { await featureStore.refresh(); },
          peerMediationMachineRpc: { accountId: 'account-1' },
          machineIrohRuntime: {
            available: true, endpoint, startAttemptAcceptor: acceptor, stopAttemptAcceptor: stopAcceptor,
            stopActiveTunnels: async () => {}, openTunnel: vi.fn(), openHttpTunnel: vi.fn(), openTransport: vi.fn(), shutdown: async () => {},
          },
        }));
        const onConnect = connect.mock.calls[0]?.[0]?.onConnect;
        if (!onConnect) throw new Error('Expected the Machine to connect before features are available');
        expect(publishedEndpoint).toBeUndefined();
        expect(acceptor).not.toHaveBeenCalled();
        const online = () => {
          for (const [listener] of fixture.onConnectionStateChange.mock.calls) {
            listener({ phase: 'online', reason: 'initial_connect', attempt: 0, nextRetryAt: null,
              lastConnectedAt: 1, lastDisconnectedAt: null, lastErrorMessage: null });
          }
        };
        available = true;
        online();
        connecting = Promise.resolve(onConnect());
        await featuresRequested.promise;
        expect(publishedEndpoint).toBeUndefined();
        releaseFeatures.resolve();
        await connecting;
        if (mode === 'retired during acceptor startup') {
          await vi.waitFor(() => expect(acceptor).toHaveBeenCalledOnce());
          const retiring = retireMachineSyncRuntimeAttempt(runtime);
          runtime = undefined;
          releaseAcceptor.resolve();
          await retiring;
          expect(stopAcceptor).toHaveBeenCalledOnce();
        }
        if (mode !== 'enabled') {
          await onConnect();
          expect(publishedEndpoint).toBeUndefined();
          expect(fixture.onPeerTcpTunnelRelayEnvelope).not.toHaveBeenCalled();
          if (mode === 'disabled') expect(acceptor).not.toHaveBeenCalled();
          expect(featureRequests).toBe(2);
          return;
        }
        await vi.waitFor(() => expect(publishedEndpoint).toEqual(endpoint));
        expect(featureRequests).toBe(2);
        expect(fixture.onPeerTcpTunnelRelayEnvelope).toHaveBeenCalledOnce();

        online();
        await onConnect();
        expect(acceptor).toHaveBeenCalledOnce();
        expect(fixture.onPeerTcpTunnelRelayEnvelope).toHaveBeenCalledOnce();
        if (!runtime) throw new Error('Expected the enabled Machine sync runtime to be active');
        await retireMachineSyncRuntimeAttempt(runtime);
        runtime = undefined;
        expect(stopAcceptor).toHaveBeenCalledOnce();
        expect(closeRelay).toHaveBeenCalledOnce();
        expect(publishedEndpoint).toBeUndefined();
      } finally {
        releaseFeatures.resolve();
        releaseAcceptor.resolve();
        await connecting;
        if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
        await home.close();
      }
    });
  });

  it.each([
    ...(['automation-read', 'transfer-ack', 'orphan-capture', 'admission-drain'] as const)
      .flatMap(heldBoundary => (['connect', 'resume'] as const).map(entry => ({ heldBoundary, entry }))),
    { heldBoundary: 'orphan-capture', entry: 'reconnect' } as const,
  ])(
    'publishes the endpoint on $entry without waiting for $heldBoundary', async ({ heldBoundary, entry }) => {
    await withConfiguredDaemonTestHome({ prefix: 'endpoint-order-' }, async ({ homeDir }) => {
      const hold = createDeferred<void>();
      let boundaryEntered = false;
      let admissionQuiescing = false;
      let endpointWrites = 0;
      let connectedSocket = 1;
      let publishedTransferOnSocket: number | undefined;
      let onConnect: (() => void | Promise<void>) | undefined;
      const log = new Logger({ logFilePath: join(homeDir, 'reconnect.log'),
        allowDangerousRemoteLogging: false, pruneCurrentProcessLogs: false });
      const restoreLogger = bindProcessLogger(log);
      const app = fastify();
      app.get('/v3/automations/worker/assignments', async () => {
        boundaryEntered = true;
        await hold.promise;
        return { assignments: [], settings: { maxActiveRunsPerMachine: 1 } };
      });
      app.get('/v3/automations/worker/run-lifecycle', async () => ({ sources: [] }));
      app.post('/v3/automations/runs/claim', async () => ({ run: null, automation: null, accountCurrentness: null }));
      await app.ready();
      const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
      const transfer = createDaemonTransferRuntimeStatePublisher({ initialTransferState: createDaemonTransferRuntimeState({
        directPeer: { featureEnabled: false, serverEnabled: false },
      }) });
      type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
      let publishOnline: (() => void) | undefined;
      const transport = { ...createApiMachineTransportFixture(),
        onConnectionStateChange: (listener: Parameters<MachineClient['onConnectionStateChange']>[0]) => {
          const state = { attempt: 0, nextRetryAt: null, lastConnectedAt: null,
            lastDisconnectedAt: null, lastErrorMessage: null } as const;
          if (entry !== 'resume') listener({ ...state, phase: 'idle', reason: null });
          publishOnline = () => listener({ ...state, phase: 'online', reason: 'initial_connect' });
          return () => { publishOnline = undefined; };
        },
        connect: (options: { onConnect?: typeof onConnect }) => { onConnect = options.onConnect; },
        setRPCHandlers: () => ({}), registerLiveStreamRelayRoutes: () => {},
        updateDaemonState: async (reduce: Parameters<MachineClient['updateDaemonState']>[0]) => {
          const state = reduce({ status: 'running' });
          if (state?.transfer) {
            if (entry === 'reconnect' && connectedSocket === 1) throw new Error('socket has been disconnected');
            if (heldBoundary === 'transfer-ack') { boundaryEntered = true; await hold.promise; }
            publishedTransferOnSocket = connectedSocket;
          } else endpointWrites++;
          return 'published' as const;
        },
        captureMachineSessionTerminal: async (): ReturnType<MachineClient['captureMachineSessionTerminal']> => {
          boundaryEntered = true; await hold.promise;
          return { v: 1, status: 'rejected', reason: 'internal_error' };
        },
        updateMachineMetadata: async () => 'published' as const,
        emitExternalSessionTranscriptUpdate: () => {},
        sendMachineLiveStreamRelayEnvelope: () => {},
        getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
      };
      let runtime: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
      let connecting: Promise<void> | undefined;
      let reconnecting: Promise<void> | undefined;
      try {
        runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId: 'endpoint-machine',
          machine: { id: 'endpoint-machine', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
          preferredHost: 'host', happyHomeDir: homeDir, happyLibDir: homeDir,
          filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false,
          isShuttingDown: () => admissionQuiescing, isPublicationQuiescing: () => false,
          createConnectedApiMachine: () => transport as unknown as MachineClient,
          attachTransferRuntimeStatePublisher: target => transfer.attachApiMachine(target),
          startAutomationWorkerForMachine: machineId => heldBoundary === 'automation-read'
            ? startAutomationWorker({ token: 'test', credentials: { token: 'test', encryption: null }, machineId, env: { NODE_ENV: 'test' } }) : null,
          startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
          orphanedDeadDaemonSessions: heldBoundary === 'orphan-capture' ? [{ sessionId: 'dead-session', trackingKey: legacyPidSessionTrackingKey(1234567), pid: 1234567 }] : [],
          spawnSessionForInternalResume: async () => ({ type: 'success', sessionId: 'unused' }),
          spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
          stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
          loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
          directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
          connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
          daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
        });
        if (!onConnect) throw new Error('Missing connected edge');
        admissionQuiescing = heldBoundary === 'admission-drain';
        publishOnline?.();
        connecting = entry === 'resume' ? runtime.resumeMachineConnectionPublications() : Promise.resolve(onConnect());
        if (admissionQuiescing) await connecting;
        else await vi.waitFor(() => expect(boundaryEntered).toBe(true));
        // No unrelated HTTP read, transfer ACK or dead-runner settlement may
        // precede the broker's first endpoint publication on a connected Machine.
        expect(endpointWrites).toBe(1);
        if (heldBoundary === 'automation-read') {
          // Transfer clients need the Machine capability advertisement even
          // while the separate Automation worker is waiting for its assignments.
          await vi.waitFor(() => expect(publishedTransferOnSocket).toBe(connectedSocket));
        }
        if (entry === 'reconnect') {
          connectedSocket = 2;
          reconnecting = Promise.resolve(onConnect());
          await vi.waitFor(() => expect(endpointWrites).toBe(2));
          // The second connected callback reaches the publication drain while
          // the previous one is still waiting on the old runner's settlement.
          await new Promise<void>(resolve => setImmediate(resolve));
          hold.resolve();
          await Promise.all([connecting, reconnecting]);
          expect(publishedTransferOnSocket).toBe(2);
          return;
        }
        hold.resolve();
        await connecting;
        expect(endpointWrites).toBe(1);
        if (entry === 'connect' && heldBoundary === 'automation-read') {
          await vi.waitFor(async () => {
            log.flushSync();
            expect(await readFile(log.logFilePath, 'utf8')).toMatch(/"phase":"automation-catch-up","status":"completed"/);
          });
        }
        log.flushSync();
        const phases = (await readFile(log.logFilePath, 'utf8')).split('\n')
          .filter(line => line.includes('Machine reconnect phase')).map(line => JSON.parse(line.slice(line.indexOf('{'))));
        const pendingPhases = !admissionQuiescing ? ['entered', 'completed'] : [];
        for (const phase of ['automation-catch-up', 'transfer-publication', 'orphan-settlement', 'endpoint-publication', 'metadata-publication', 'pending-recovery']) {
          if (phase === 'automation-catch-up' && entry !== 'resume' && heldBoundary !== 'automation-read') {
            expect(phases.filter(record => record.phase === phase)).toEqual([]);
            continue;
          }
          if (phase === 'automation-catch-up' && entry === 'resume' && heldBoundary === 'automation-read') {
            // The connection read, then the handoff read again.
            expect(phases.filter(record => record.phase === phase).map(record => record.status).sort())
              .toEqual(['completed', 'completed', 'entered', 'entered']);
            continue;
          }
          expect(phases.filter(record => record.phase === phase).map(record => record.status)).toEqual(
            phase === 'pending-recovery' ? pendingPhases
              : admissionQuiescing && phase !== 'endpoint-publication' ? [] : ['entered', 'completed']);
        }
      } finally {
        hold.resolve(); await Promise.all([connecting, reconnecting]);
        if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
        restoreHttp(); await app.close(); restoreLogger();
      }
    });
  });

  it.each((['connect', 'resume'] as const).flatMap(entry => [
    { entry, publicationOutcome: 'published' as const, pending: 'none' as const },
    { entry, publicationOutcome: 'published' as const, pending: 'independent' as const },
    ...(['published', 'unchanged', 'suppressed', 'failed'] as const).map(publicationOutcome =>
      ({ entry, publicationOutcome, pending: 'broker-blocked' as const })),
  ]))(
    'uses one discovery pass on $entry with $pending demand and $publicationOutcome endpoint ACK', async ({ entry, publicationOutcome, pending }) => {
    await withConfiguredDaemonTestHome({ prefix: 'pending-endpoint-' }, async ({ homeDir }) => {
      const machineId = 'pending-machine';
      const sessionId = 'c111111111111111111111111';
      const heldSessionId = 'c222222222222222222222222';
      const credentials = { token: 'e30.eyJzdWIiOiJvd25lciJ9.signature', encryption: null } as const;
      const createSession = (id: string) => ({ ...createSessionNotificationContextFixture(id), encryptionMode: 'plain' as const, active: false,
        metadataLayoutVersion: 0 as const, pendingCount: 1, pendingVersion: 1,
        pendingActivationAuthorization: { requestId: 'input-1', requestedAt: 12, status: 'waiting' as const },
        metadata: JSON.stringify({ machineId, path: homeDir, flavor: 'codex', codexSessionId: `native-${id}`,
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' } }) });
      const sessions = pending === 'none' ? [] : pending === 'independent'
        ? [createSession(sessionId)] : [createSession(heldSessionId), createSession(sessionId)];
      const app = fastify();
      const failedActivations: unknown[] = [];
      const listResponse = createCompactSessionListQueryResponseFixture({ sessions,
        nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
      app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
      app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
      let inventoryTraversals = 0;
      app.get('/v2/sessions', async () => { inventoryTraversals++; return listResponse; });
      app.post('/v2/sessions/read-batch', async request => createSessionReadBatchResponseFixture({
        request: request.body, sessions }));
      app.get('/v2/sessions/:sessionId', async request => ({
        session: sessions.find(session => session.id === (request.params as { sessionId: string }).sessionId) }));
      app.get('/v2/sessions/:sessionId/pending', async () => ({ pending: [{ localId: 'input-1', messageRole: 'user',
        requestedAction: { v: 1, kind: 'send_now' }, deliveryStatus: { status: 'queued' } }] }));
      app.post('/v2/sessions/:sessionId/follows/inactive-observations', async () => ({ ok: false, v: 1, error: 'forbidden' }));
      app.post('/v2/follows/pending-receivers', async () => ({ ok: true, v: 1, sessionIds: [] }));
      app.post('/v2/sessions/:sessionId/pending/activation/fail', async request => {
        failedActivations.push(request.body);
        return { ok: true, didFail: true };
      });
      await app.ready();
      const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
      const endpointAck = createDeferred<void>();
      const endpointEntered = createDeferred<void>();
      const metadataAck = createDeferred<void>();
      let metadataEntered = false;
      let publishedInstallationKey: string | undefined;
      let published: ReturnType<Parameters<MachineClient['updateMachineMetadata']>[0]> | undefined;
      // A container with a Restricted sign-in: the Home projects the relation into its row and refuses its managed read.
      const containerMetadata = { host: 'old-host', platform: 'linux', happyCliVersion: 'old', homeDir, happyHomeDir: homeDir,
        happyLibDir: homeDir, devcontainerChild: { relation: { managedMachineId: 'managed-child',
          managedMachineKind: 'devcontainer' as const, parentMachineId: 'controller' },
          observation: { nativeResourceId: 'native-child', user: 'root', workspaceFolder: '/work',
            storage: { kind: 'child' as const, childPath: '/work' } } } };
      const installation = await readOrCreateInstallationIdentity();
      const unrelatedStartup = createDeferred<void>();
      const unrelatedStartupEntered = createDeferred<void>();
      let endpointPublished = false;
      let running = false;
      let attempts = 0;
      let onConnect: (() => void | Promise<void>) | undefined;
      type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
      // Socket publication acknowledgements and physical runner launch are the boundaries.
      // Real reconnect composition, Pending discovery, eligibility and retry classification run beneath them.
      const transport = { ...createApiMachineTransportFixture(),
        connect: (options: { onConnect?: typeof onConnect }) => { onConnect = options.onConnect; },
        setRPCHandlers: () => ({}), registerLiveStreamRelayRoutes: () => {},
        updateDaemonState: async () => { endpointEntered.resolve(); await endpointAck.promise;
          if (publicationOutcome === 'failed') throw new Error('Endpoint publication failed');
          endpointPublished = publicationOutcome !== 'suppressed'; return publicationOutcome; },
        updateMachineMetadata: async (reduce: Parameters<MachineClient['updateMachineMetadata']>[0]) => {
          metadataEntered = true;
          published = reduce(null);
          publishedInstallationKey = published.installationKeyFingerprint;
          await metadataAck.promise;
          return 'published' as const;
        },
        emitExternalSessionTranscriptUpdate: () => {},
        sendMachineLiveStreamRelayEnvelope: () => {},
        getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
      };
      let runtime: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
      let connecting: Promise<void> | undefined;
      try {
        runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId, credentials,
          machine: { id: machineId, encryptionMode: 'plain', metadata: pending === 'independent' ? containerMetadata : null,
            metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_child_home', machineId }),
          preferredHost: 'host', happyHomeDir: homeDir, happyLibDir: homeDir,
          filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
          createConnectedApiMachine: () => transport as unknown as MachineClient,
          attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
          startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
          spawnSessionForInternalResume: async options => {
            if (options.existingSessionId === heldSessionId) {
              unrelatedStartupEntered.resolve();
              await unrelatedStartup.promise;
              return { type: 'success', sessionId: heldSessionId };
            }
            expect(options.existingSessionId).toBe(sessionId);
            expect(options.executionAuthorization).toMatchObject({ requestId: 'input-1', requestedAt: 12 });
            attempts++;
            if (pending === 'broker-blocked' && !endpointPublished) {
              return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
                errorMessage: 'Broker unavailable', errorDetail: { kind: 'launch_error', code: 'broker_unavailable',
                  message: 'Initiator endpoint missing' } };
            }
            running = true;
            return { type: 'success', sessionId };
          },
          spawnSession: async () => { throw new Error('Pending must use internal resume'); },
          stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => running,
          loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
          directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
          connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
          daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
        });
        if (!onConnect) throw new Error('Machine reconnect callback missing');
        connecting = entry === 'connect' ? Promise.resolve(onConnect()) : runtime.resumeMachineConnectionPublications();
        await endpointEntered.promise;
        if (pending === 'broker-blocked') await unrelatedStartupEntered.promise;
        await vi.waitFor(() => expect(inventoryTraversals).toBe(1));
        if (pending !== 'none') await vi.waitFor(() => expect(attempts).toBe(1));
        expect(running).toBe(pending === 'independent');
        expect(failedActivations).toEqual([]);
        if (pending === 'independent') {
          await vi.waitFor(() => expect(publishedInstallationKey).toBe(computeMachineInstallationKeyFingerprintV1(
            decodeBase64(readInstallationMlDsa65PublicKey(installation), 'base64url'))));
        }
        endpointAck.resolve();
        if (pending === 'broker-blocked' && (publicationOutcome === 'published' || publicationOutcome === 'unchanged')) {
          // Metadata and another Session's physical startup remain held.
          await vi.waitFor(() => expect(running).toBe(true));
          expect(attempts).toBe(2);
          await vi.waitFor(() => expect(metadataEntered).toBe(true));
        }
        unrelatedStartup.resolve();
        metadataAck.resolve();
        await connecting;
        if (pending === 'independent') {
          await vi.waitFor(() => expect(published).toMatchObject({ host: 'host', happyCliVersion: 'test',
            devcontainerChild: containerMetadata.devcontainerChild }));
        }
        expect(inventoryTraversals).toBe(1);
        expect(running).toBe(pending === 'independent' || pending === 'broker-blocked' && endpointPublished);
        expect(attempts).toBe(pending === 'none' ? 0 : pending === 'independent' ? 1 : endpointPublished ? 2 : 1);
        expect(failedActivations).toEqual([]);
      } finally {
        endpointAck.resolve(); metadataAck.resolve(); unrelatedStartup.resolve();
        await connecting;
        if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
        restoreHttp(); await app.close();
      }
    });
  });

  it.each(['orphan', 'live-runner', 'newer-running', 'newer-starting', 'respawn-pending'] as const)(
    'reconciles Starting after restart before a runner marker exists ($0)', async restartState => {
    const machineId = 'starting-machine';
    await withConfiguredDaemonTestHome({ prefix: 'pre-runner-restart-', machineId }, async ({ homeDir }) => {
      const sessionId = 'c111111111111111111111111';
      const credentials = { token: 'e30.eyJzdWIiOiJvd25lciJ9.signature', encryption: null } as const;
      const birthEvidenceAt = Date.now();
      let persisted: ReturnType<typeof createSessionRecordFixture> | undefined;
      let birthTag: string | undefined;
      const readPersisted = () => {
        if (!persisted) throw new Error('Expected the Home to have committed the Session');
        return persisted;
      };
      const api = { getOrCreateSession: async request => {
        birthTag = request.tag;
        const fields = buildSessionMetadataEnvelopeCreateFields({
          credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
          writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
          // Represent a committed Starting row on the pre-fix producer so that
          // only missing restart settlement can fail this test.
          metadata: { lifecycleState: 'starting', lifecycleStateSince: birthEvidenceAt, ...request.metadata },
          agentState: { controlledByUser: false },
        });
        persisted = createSessionRecordFixture({ id: sessionId, tag: request.tag, share: null, encryptionMode: 'plain',
          metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
          ownerMetadata: fields.ownerMetadata, agentState: fields.agentState });
        return { ...createPlainSessionFixture({ id: sessionId }),
          sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
          launchWitness: { accountEncryptionMode: 'plain', rawSession: V2SessionByIdResponseSchema.parse({ session: persisted }).session } };
      } } satisfies Parameters<typeof commitDaemonLaunchSession>[0]['api'];
      const birth = await commitDaemonLaunchSession({ api, credentials, directory: homeDir, localBirthMachineId: machineId,
        accountSettings: {}, options: { directory: homeDir, machineId } });
      expect(birth).toMatchObject({ ok: true, session: { sessionId, created: true } });

      const rawBirth = readPersisted();
      const bornOwner = StoredSessionOwnerMetadataEnvelopeV1Schema.parse(rawBirth.ownerMetadata);
      if (bornOwner.t !== 'plain') throw new Error('Expected the born Plain Session');
      const startingAt = bornOwner.v.runtime?.lifecycleStateSince ?? birthEvidenceAt;
      const newerState = restartState === 'newer-running' ? 'running'
        : restartState === 'newer-starting' ? 'starting' : undefined;
      if (newerState) {
        persisted = { ...rawBirth, ownerMetadata: { ...bornOwner, v: { ...bornOwner.v,
          runtime: { ...bornOwner.v.runtime, lifecycleState: newerState, lifecycleStateSince: startingAt + 1 },
        } } };
      }
      const app = fastify();
      const sessionPath = `/v2/sessions/${sessionId}`;
      app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
      app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
      app.get('/v2/sessions', async () => createCompactSessionListQueryResponseFixture({
        sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
      }));
      app.post('/v2/sessions/lookup-by-tags', async request => {
        const { tags } = SessionLookupByTagsRequestV2Schema.parse(request.body);
        return { sessions: birthTag && tags.includes(birthTag) ? [readPersisted()] : [] };
      });
      app.get(sessionPath, async () => ({ session: readPersisted() }));
      app.patch(sessionPath, async request => {
        const patch = SessionMetadataTuplePatchV1Schema.parse(request.body);
        if (patch.mode !== 'owner') throw new Error('Expected the same owner metadata tuple used by the runner');
        const row = readPersisted();
        expect(patch.sharedMetadata.expectedVersion).toBe(row.metadataVersion);
        expect(patch.agentState.expectedVersion).toBe(row.agentStateVersion);
        persisted = { ...row, ownerMetadata: patch.ownerMetadata, metadata: patch.sharedMetadata.ciphertext,
          metadataVersion: row.metadataVersion + 1, agentState: patch.agentState.ciphertext, agentStateVersion: patch.agentState.expectedVersion + 1 };
        return SessionMetadataTuplePatchSuccessV1Schema.parse({ success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version: persisted.metadataVersion }, agentState: { version: persisted.agentStateVersion } });
      });
      await app.ready();
      const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
      let onConnect: (() => void | Promise<void>) | undefined;
      type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
      const transport = { ...createApiMachineTransportFixture(),
        connect: (options: { onConnect?: typeof onConnect }) => { onConnect = options.onConnect; },
        setRPCHandlers: () => ({}), registerLiveStreamRelayRoutes: () => {},
        updateDaemonState: async () => 'published' as const,
        updateMachineMetadata: async () => 'published' as const,
        getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
      };
      let runtime: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
      const liveLock = restartState === 'live-runner' ? await acquireSessionRunnerLock({ sessionId, happyHomeDir: homeDir }) : undefined;
      try {
        if (liveLock && !liveLock.ok) throw new Error('Expected to acquire the live runner lock');
        runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', credentials, machineId,
          machine: { id: machineId, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
          preferredHost: 'host', happyHomeDir: homeDir, happyLibDir: homeDir,
          filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
          createConnectedApiMachine: () => transport as unknown as MachineClient,
          attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
          startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
          orphanedDeadDaemonSessions: [],
          spawnSessionForInternalResume: async () => { throw new Error('Reconciliation must not launch a new runner'); },
          spawnSession: async () => { throw new Error('Reconciliation must not start a Session'); },
          stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
          isSessionRespawnPending: () => restartState === 'respawn-pending',
          loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
          directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
          connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
          daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
        });
        if (!onConnect) throw new Error('Missing daemon connected startup edge');
        await onConnect();
        const owner = StoredSessionOwnerMetadataEnvelopeV1Schema.parse(readPersisted().ownerMetadata);
        if (owner.t !== 'plain') throw new Error('Expected the Plain Account owner metadata');
        if (restartState === 'orphan') {
          expect(owner.v.runtime?.lifecycleState).toBe('stopped');
          expect(owner.v.runtime?.lifecycleStateSince).toBeGreaterThanOrEqual(startingAt);
        } else {
          expect(owner.v.runtime).toMatchObject(newerState
            ? { lifecycleState: newerState, lifecycleStateSince: startingAt + 1 }
            : { lifecycleState: 'starting', lifecycleStateSince: startingAt });
        }
      } finally {
        if (liveLock?.ok) await liveLock.release();
        if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
        restoreHttp();
        await app.close();
      }
    });
  });

  it.each([
    { ownership: 'untracked', expectedEnds: ['turn-1'] },
    // The marker stays when its servers can't be ended, so the next connection tries again.
    { ownership: 'untracked, ending fails once', expectedEnds: ['turn-1'] },
    // Its exit is still being settled by this daemon, which then hands the held Agent to the respawn.
    { ownership: 'exit-settling', expectedEnds: [] },
    { ownership: 'respawn-pending', expectedEnds: [] },
    { ownership: 'respawn-pending, new Agent', expectedEnds: ['turn-1'] },
  ] as const)('ends a dead runner turn and the servers it left on reconnect only when nobody owns it ($ownership)', async ({ ownership, expectedEnds }) => {
    await withConfiguredDaemonTestHome({ prefix: 'orphan-turn-owner-' }, async ({ homeDir }) => {
      const sessionId = 'c222222222222222222222222';
      const deadPid = 99_999_999;
      const trackingKey = legacyPidSessionTrackingKey(deadPid);
      await writeSessionMarker({ trackingKey, pid: deadPid, happySessionId: sessionId, startedBy: 'daemon',
        processStartTimeMs: 1, activeTurnId: 'turn-1' });
      const servers = createManagedServiceDurabilityOwner({ rootDir: join(homeDir, 'managed-servers'),
        observeProcessStartIdentity: observeManagedServiceProcessStartIdentity });
      const server = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"],
        { detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      const serverExited = once(server, 'exit');
      await once(server, 'message');
      await servers.publishEndpointProjection({ sessionId, pluginId: 'opencode', contributionId: 'opencode/agent', serverId: 'opencode-server',
        instanceId: 'left-server', custodyOwner: 'sessionRunner', mode: 'managedSpawn', createdAtMs: Date.now(),
        sourceCustody: { kind: 'managed', immutableGenerationId: 'generation', installSource: 'npm' },
        endpoint: { baseUrl: 'http://127.0.0.1:4312', host: '127.0.0.1', port: 4312 },
        process: { pid: server.pid!, startIdentity: (await observeManagedServiceProcessStartIdentity(server.pid!))! } });
      const serverAlive = () => { try { process.kill(server.pid!, 0); return true; } catch { return false; } };
      const endedTurns: string[] = [];
      let respawned = false;
      let endingFails = ownership === 'untracked, ending fails once';
      let onConnect: (() => void | Promise<void>) | undefined;
      type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
      const transport = { ...createApiMachineTransportFixture(),
        connect: (options: { onConnect?: typeof onConnect }) => { onConnect = options.onConnect; },
        setRPCHandlers: () => ({}), registerLiveStreamRelayRoutes: () => {},
        updateDaemonState: async () => 'published' as const,
        updateMachineMetadata: async () => 'published' as const,
        getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
        enqueueDaemonTerminalExactTurnEnd: async (mutation: { turnId: string }) => { endedTurns.push(mutation.turnId); },
        captureMachineSessionTerminal: async () => ({ v: 1 as const, status: 'already_inactive' as const, sessionId }),
        finalizeMachineSessionTerminal: async () => ({ v: 1 as const, status: 'closed' as const, sessionId }),
      };
      const app = fastify();
      await app.ready();
      const restoreHttp = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
      let runtime: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
      try {
        runtime = await bootstrapMachineSyncRuntime({ cliVersion: 'test', machineId: 'orphan-machine',
          credentials: { token: 'e30.eyJzdWIiOiJvd25lciJ9.signature', encryption: null },
          machine: { id: 'orphan-machine', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
          preferredHost: 'host', happyHomeDir: homeDir, happyLibDir: homeDir,
          filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false, isShuttingDown: () => false,
          createConnectedApiMachine: () => transport as unknown as MachineClient,
          attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
          startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
          orphanedDeadDaemonSessions: [],
          spawnSessionForInternalResume: async () => { throw new Error('Reconciliation must not launch a new runner'); },
          spawnSession: async () => { throw new Error('Reconciliation must not start a Session'); },
          stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => respawned,
          isSessionRespawnPending: () => ownership.startsWith('respawn-pending') && !respawned,
          isSessionAgentKept: () => ownership === 'respawn-pending',
          retireSessionRunnerOwnedManagedServices: async ended => {
            if (endingFails) { endingFails = false; throw new Error('Fixture servers cannot be ended'); }
            await servers.retireSessionRunnerOwnedProjections({ sessionId: ended });
          },
          readStartingTrackedSessions: () => ownership === 'exit-settling' && !respawned
            ? [{ trackingKey, pid: deadPid, happySessionId: sessionId, startedBy: 'daemon' } as TrackedSession] : [],
          loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
          directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
          connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
          daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
        });
        if (!onConnect) throw new Error('Missing daemon connected startup edge');
        await onConnect();
        expect(endedTurns).toEqual(expectedEnds);
        if (ownership === 'untracked, ending fails once') {
          expect(serverAlive()).toBe(true);
          await onConnect();
        }
        if (ownership.startsWith('untracked')) {
          await vi.waitFor(() => expect(serverAlive()).toBe(false), { timeout: 10_000 });
          return;
        }
        // The respawned runner answers the same turn; the dead runner's record no longer names it.
        // With a new Agent nobody answers it: it was ended above, and only once.
        if (ownership !== 'respawn-pending, new Agent') await updateSessionMarkerActiveTurn({ trackingKey, sessionId, activeTurnId: null });
        respawned = true;
        await onConnect();
        expect(endedTurns).toEqual(expectedEnds);
        expect(serverAlive()).toBe(true);
      } finally {
        if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
        await serverExited;
        if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
        restoreHttp();
        await app.close();
      }
    });
  });

  it('exposes refreshPeerMediationEndpointPublication to republish live Iroh endpoint relayUrls after in-place adoption', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'endpoint-relay-republish-' }, async ({ homeDir }) => {
      const publishedIrohEndpoints: unknown[] = [];
      let currentEndpoint: { endpointId: string; relayUrls?: string[]; directAddresses?: string[] } = {
        endpointId: 'a'.repeat(64),
        directAddresses: ['127.0.0.1:7777'],
      };
      const fakeMachineIrohRuntime = {
        available: true as const,
        get endpoint() {
          return currentEndpoint;
        },
        applyRelayConfig: async (relayConfig: { relayUrls: readonly string[] }) => {
          currentEndpoint = { ...currentEndpoint, relayUrls: [...relayConfig.relayUrls] };
          return true;
        },
        startAttemptAcceptor: async () => undefined,
        stopActiveTunnels: async () => undefined,
        stopAttemptAcceptor: async () => undefined,
        openTunnel: async () => { throw new Error('unused'); },
        openHttpTunnel: async () => { throw new Error('unused'); },
        openTransport: async () => { throw new Error('unused'); },
        shutdown: async () => undefined,
      };
      let onConnect: (() => void | Promise<void>) | undefined;
      type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;
      const transport = {
        ...createApiMachineTransportFixture(),
        connect: (options: { onConnect?: typeof onConnect }) => { onConnect = options.onConnect; },
        setRPCHandlers: () => ({}),
        registerLiveStreamRelayRoutes: () => {},
        updateDaemonState: async (reduce: Parameters<MachineClient['updateDaemonState']>[0]) => {
          const state = reduce({ status: 'running' });
          if (state?.peerMediation?.iroh?.endpoint) {
            publishedIrohEndpoints.push(state.peerMediation.iroh.endpoint);
          }
          return 'published' as const;
        },
        updateMachineMetadata: async () => 'published' as const,
        emitExternalSessionTranscriptUpdate: () => {},
        sendMachineLiveStreamRelayEnvelope: () => {},
        getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
      };
      const transfer = createDaemonTransferRuntimeStatePublisher({
        initialTransferState: createDaemonTransferRuntimeState({
          directPeer: { featureEnabled: false, serverEnabled: false },
        }),
      });
      let runtime: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
      try {
        runtime = await bootstrapMachineSyncRuntime({
          cliVersion: 'test',
          machineId: 'relay-republish-machine',
          machine: { id: 'relay-republish-machine', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
          preferredHost: 'host',
          happyHomeDir: homeDir,
          happyLibDir: homeDir,
          filesystemAccessPolicy: { kind: 'osUser' },
          takeoverRequested: false,
          isShuttingDown: () => false,
          isPublicationQuiescing: () => false,
          createConnectedApiMachine: () => transport as unknown as MachineClient,
          attachTransferRuntimeStatePublisher: target => transfer.attachApiMachine(target),
          startAutomationWorkerForMachine: () => null,
          startMemoryWorkerForMachine: async () => null,
          startVoiceInferenceWorkerForMachine: async () => null,
          orphanedDeadDaemonSessions: [],
          spawnSessionForInternalResume: async () => ({ type: 'success', sessionId: 'unused' }),
          spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
          stopSession: async () => ({ status: 'stopped' }),
          isSessionAlreadyRunning: async () => false,
          loadLocalSessionMetadataForHandoff: async () => null,
          beforeShutdown: async () => {},
          requestShutdown: () => {},
          directPeerServerLifecycle: null,
          directTransferRegistryHost: createCliRegistryHostV1(),
          connectedServiceRefreshLoopHandle: null,
          connectedServiceQuotasLoopHandle: null,
          daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
          peerMediationMachineRpc: {
            accountId: 'acc-1',
            serverFeatures: {
              features: {
                machines: {
                  enabled: true,
                  rpc: {
                    enabled: true,
                    directPeer: { enabled: true },
                  },
                },
              },
              capabilities: {
                machines: {
                  peerMediation: {
                    grantSigningKeys: [{ keyId: 'key-1', publicKey: 'A'.repeat(43), expiresAt: null }],
                  },
                },
              },
            } as never,
          },
          machineIrohRuntime: fakeMachineIrohRuntime as never,
        });
        expect(onConnect).toBeTypeOf('function');
        await onConnect!();
        expect(publishedIrohEndpoints.at(-1)).toEqual({
          endpointId: 'a'.repeat(64),
          directAddresses: ['127.0.0.1:7777'],
        });

        await fakeMachineIrohRuntime.applyRelayConfig({ relayUrls: ['https://relay.example.test/'] });
        expect(runtime.refreshPeerMediationEndpointPublication).toBeTypeOf('function');
        await runtime.refreshPeerMediationEndpointPublication!();
        expect(publishedIrohEndpoints.at(-1)).toEqual({
          endpointId: 'a'.repeat(64),
          directAddresses: ['127.0.0.1:7777'],
          relayUrls: ['https://relay.example.test/'],
        });
      } finally {
        if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
      }
    });
  });
});
