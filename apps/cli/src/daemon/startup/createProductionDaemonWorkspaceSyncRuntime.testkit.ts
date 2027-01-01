import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import type { CallWorkspaceSyncSeedExport } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import { createPlainProjectAccountRowsSnapshotFixture } from '@/workspaces/projectAccountRowsFixture.testkit';
import { join } from 'node:path';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { WorkspaceSyncController } from '@/workspaces/sync/workspaceSyncController';
import { expect, onTestFinished, vi } from 'vitest';
import axios, { type AxiosRequestConfig } from 'axios';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { createIrohNodeNativeModule, IROH_MACHINE_ADMISSION_PATH, IROH_MACHINE_APPLICATION_CAPABILITY_HEADER,
  IROH_MACHINE_APPLICATION_PORT_HEADER, IROH_MACHINE_REMOTE_ENDPOINT_HEADER } from '@happier-dev/iroh-native/node';
import { readSettings, updateSettings, type StoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { computeWorkspaceSyncPolicyDigest, createDirectRouteGrantSigningInputV2 } from '@happier-dev/protocol';
import type { DirectRouteGrantRequestV2, SignedDirectRouteGrantV2 } from '@happier-dev/protocol';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { SOCKET_RPC_EVENTS, WorkspaceSyncSeedCarrierV1Schema } from '@happier-dev/protocol/socketRpc';
import { resolveHomeTargetFromDescriptor, type ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import type { DevcontainerChildProjectionV1 } from '@happier-dev/protocol/machines/managed/devcontainerV1';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { WorkspaceSyncPhysicalEndpointV1Schema, type WorkspaceSyncPhysicalEndpointV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createSocketRpcContinuation, socketRpcCodec, type SocketRpcContent, type SocketRpcContinuationHandler } from '@happier-dev/sync-client';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { registerMachineWorkspaceSyncRpcHandlers } from '@/api/machine/rpcHandlers.workspaceSync';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { openWorkspaceSyncTargetOperationContinuation } from '@/api/rpc/workspaceSyncOperationContinuation';
import type { WorkspaceSyncTargetPhaseDescriptor } from '@/workspaces/sync/workspaceSyncTargetAuthority';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createDaemonPluginDevelopmentRootsOwner } from '@/plugins/daemon/developmentRoots';
import { readProjectAccountRows, subscribeActiveProjectAccountRowsSnapshot, withdrawActiveProjectAccountRowsSnapshot,
  type ActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createWorkspaceRootOwnershipManager } from '@/workspaces/sync/workspaceSyncRootOwnership';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import type { MutagenControlCommandV1, MutagenSessionSummaryV1 } from '@/workspaces/sync/transport/workspaceSyncBrokerProtocol';
import { BrokerProtocolError } from '@/workspaces/sync/transport/workspaceSyncBrokerProtocol';
import { listenWorkspaceSyncBroker } from '@/workspaces/sync/transport/workspaceSyncBroker';
import { WorkspaceSyncBrokerClient, createMutagenChangeWaitBoundary } from '@/workspaces/sync/transport/workspaceSyncBrokerClient.testkit';
import { createWorkspaceSyncPeerIdentityValidator } from '@/workspaces/sync/transport/workspaceSyncPeerIdentity';
import { createWorkspaceMachineCarrierTunnelOpen } from '@/daemon/peer/iroh/workspaceMachineCarrierTunnelOpen';
import { createPeerMediationLoopbackApp } from '@/daemon/peer/mediation/loopback/server';
import { startAdmittedTransferTcpProxy } from '@/machines/transfer/admittedTransferTcpProxy.testkit';
import type { MachineCarrierTransportOpenInput } from '@/daemon/peer/iroh/machineCarrier';
import { createDaemonMachineIrohRuntime, type DaemonMachineIrohRuntime } from '@/daemon/peer/iroh/daemonMachineIrohRuntime';
import { IrohMachineHandshakeV1Schema, type IrohMachineHandshakeV1 } from '@happier-dev/protocol/connectivity/iroh/machineHandshakeV1';
import { createDaemonWorkspaceSyncBroker } from './createDaemonWorkspaceSyncBroker';
import type { FiniteTransferMachineTunnel, WorkspaceSyncMachineTunnel, WorkspaceSyncMachineTunnelOpenInput } from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import { createDaemonWorkspaceSyncRuntime, type DaemonWorkspaceSyncRuntime } from './createDaemonWorkspaceSyncRuntime';
import { createProductionDaemonWorkspaceSyncRuntime, type ProductionDaemonWorkspaceSyncFactories } from './createProductionDaemonWorkspaceSyncRuntime';
import { installationKeysAnswerFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

const contentPolicyInput = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };

/** A native endpoint whose dials fail: a fixture replaces exactly the dial it exercises. */
function unopenedNativeRuntime(endpointId: string): DaemonMachineIrohRuntime {
  return { available: true, endpoint: { endpointId },
    startAttemptAcceptor: async () => undefined, stopActiveTunnels: async () => undefined,
    stopAttemptAcceptor: async () => undefined, shutdown: async () => undefined,
    openTunnel: async () => { throw new Error('Native tunnel must not open without target authority'); },
    openHttpTunnel: async () => { throw new Error('Native HTTP tunnel must not open without target authority'); },
    openTransport: async () => { throw new Error('Native transport must not open without target authority'); } };
}

/**
 * Home's relay for a call whose receiver talks back to its caller while it runs (removing a copy on
 * another computer). Both ends of the conversation and its codec are the real ones.
 */
async function withRelayedOperation<T>(source: ReturnType<typeof createApiSessionSocketStub>, call: Readonly<{ requestId: string; method: string }>,
  run: (operation: NonNullable<RpcHandlerContext['localActionContext']>) => Promise<T>): Promise<T> {
  const relay = (from: string, frame: object) => {
    const delivery: Record<string, unknown> = { ...frame, requestId: call.requestId, senderSocketId: from };
    delete delivery.returnTo; // Home consumes the return route itself.
    return delivery;
  };
  const target = createApiSessionSocketStub({ connected: true, emit: (event, [frame]) => {
    if (event === SOCKET_RPC_EVENTS.CONTINUATION && frame && typeof frame === 'object') source.trigger(event, relay('target', frame));
  } });
  source.emit.mockImplementation((event: string, frame: unknown) => {
    if (event === SOCKET_RPC_EVENTS.CONTINUATION && frame && typeof frame === 'object') target.trigger(event, relay('source', frame));
  });
  source.trigger(SOCKET_RPC_EVENTS.CONTINUATION, { requestId: call.requestId, selectedSocketId: 'target' });
  const work = new AbortController();
  let answer: SocketRpcContinuationHandler = async () => { throw new Error('The operation is not open'); };
  const channel = createSocketRpcContinuation({ socket: target, requestId: call.requestId, method: call.method, content: { mode: 'plain' },
    returnTo: { socketId: 'source', requestId: call.requestId }, signal: work.signal, onRequest: (value, reply) => answer(value, reply) });
  try {
    const operation = await openWorkspaceSyncTargetOperationContinuation(channel, work.signal, handler => { answer = handler; }, () => work.abort());
    const result = await run(operation);
    await operation.flushOperationUpdates();
    return result;
  } finally { channel.dispose(); }
}

/** Direct-runtime fixtures already have their Machine transport installed. */
export async function createStartedProductionDaemonWorkspaceSyncRuntime(...args: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>) {
  const runtime = await createProductionDaemonWorkspaceSyncRuntime(...args);
  runtime.start();
  return runtime;
}

// The real daemon-applied registry outlives each workspace fixture. Keep its
// private store valid while the singleton is warm; never shut down or delete a
// serving registry's home between tests. Process/OS temp cleanup owns this home.
let pluginRuntimeHome: Promise<string> | undefined;
let pluginRuntimeDevelopmentRoots: ReturnType<typeof createDaemonPluginDevelopmentRootsOwner> | undefined;

// Read before any test replaces it: a caller's own spy would otherwise call itself.
const nativeFetch = globalThis.fetch;

/** Install the same daemon-applied SCM runtime used by composed native fixtures. */
export async function acquireWorkspaceSyncTestScmRuntime(onPhase?: (phase: string) => void): Promise<PluginRuntimeRegistryLease> {
  return await pluginReloadController.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => {
        onPhase?.('SCM runtime home');
        const happyHomeDir = await (pluginRuntimeHome ??= mkdtemp(join(tmpdir(), 'happier-bind-child-plugin-runtime-')));
        const developmentRoots = pluginRuntimeDevelopmentRoots ??= createDaemonPluginDevelopmentRootsOwner({
          happyHomeDir,
          // This fixture admits exact bundled source roots lazily. It does not
          // initialize watchers or authorize a development-reload workflow.
          submitObservation: async () => { throw new Error('Development reload is not installed in this fixture'); },
        });
        onPhase?.('SCM contribution registry');
        const contributes = await resolveMergedContributionRegistry({ happyHomeDir });
        const pluginIds = [...new Set([...(contributes.scmHostingProviders ?? []), ...(contributes.scmBackends ?? [])]
          .flatMap(contribution => contribution.pluginId ? [contribution.pluginId] : []))];
        onPhase?.('SCM executable plugin registry');
        return await resolveExecutablePluginRuntimeRegistry({ happyHomeDir, contributes, pluginIds,
          resolveDevelopmentSourceAuthority: developmentRoots.resolveDevelopmentSourceAuthority });
      },
    });
}

/**
 * Compiles the source control plugins once, the way the first copy's worker loads them. Otherwise that copy
 * pays for it within its own time limit.
 */
export async function warmWorkspaceSyncTestScmWorker(): Promise<void> {
  const { createWorkspaceEffectScmRegistry, prepareAdmittedScmEffect } = await import('@/workspaces/activation/workspaceEffect');
  const lease = await acquireWorkspaceSyncTestScmRuntime();
  const guestHome = await mkdtemp(join(tmpdir(), 'managed-scm-worker-plugins-'));
  const { effect } = await prepareAdmittedScmEffect({ registry: lease.registry, managedGuest: true });
  await (await createWorkspaceEffectScmRegistry(effect, { managedGuestHome: guestHome })).dispose();
  await lease.release();
  await rm(guestHome, { recursive: true, force: true });
}

/** Native artifact/process boundaries with the real broker, controller and target admission. */
export function createWorkspaceSyncNativeProcessTestBoundary(options: Readonly<{
  onCommand?: (command: MutagenControlCommandV1) => Promise<void>;
  /** Like the real engine: both endpoints stay connected from the first cycle until the session stops. */
  keepsEndpointsConnected?: true;
  acquireArtifact?: () => Promise<void>;
}> = {}) {
  const sessions = new Map<string, MutagenSessionSummaryV1>();
  const commands: MutagenControlCommandV1[] = [];
  const connected = new Map<string, Awaited<ReturnType<WorkspaceSyncBrokerClient['openStream']>>['stream'][]>();
  const disconnect = (id: string) => { for (const stream of connected.get(id) ?? []) stream.end(); connected.delete(id); };
  let client: WorkspaceSyncBrokerClient | undefined;
  let finish: (() => void) | undefined;
  const factories: Partial<ProductionDaemonWorkspaceSyncFactories> = {
    stopRetainedNativeProcesses: async () => undefined,
    createDaemonRuntime: deps => createDaemonWorkspaceSyncRuntime({ ...deps,
      resolveInstalledComponentPaths: () => {
        if (options.acquireArtifact) throw new Error('Fixture artifact is not installed');
        return { currentPath: '/fixture-engine', resolvedCurrentPath: '/fixture-engine' };
      },
      ensureInstalledComponent: async ({ validatePayload }) => {
        await options.acquireArtifact?.();
        return { installRoot: '/fixture-engine', currentPath: '/fixture-engine', previousPath: '/fixture-engine/previous',
          versionsDir: '/fixture-engine/versions', binaryPath: '/fixture-engine/manager', nodeEntrypointPath: null,
          shimPaths: [], resolvedCurrentPath: '/fixture-engine', resolvedBinaryPath: '/fixture-engine/manager',
          resolvedNodeEntrypointPath: null,
          validatedPayload: { root: '/fixture-engine', result: await validatePayload('/fixture-engine') } };
      },
      resolveArtifactPaths: () => ({ managerPath: '/fixture-engine/manager', agentPath: '/fixture-engine/agent' }),
      assertArtifactPayload: () => ({ engineVersion: '0.18.1', protocolEpoch: 'external-stream-v1' }),
    }),
    createBroker: async input => {
      const peerIdentityValidator = createWorkspaceSyncPeerIdentityValidator({
        resolveExecutable: () => '/fixture-peer-identity',
        observe: async () => ({ pid: process.pid, uid: process.getuid!(), gid: process.getgid!() }),
      });
      peerIdentityValidator.setExpectedSidecarPid(process.pid);
      const handle = await createDaemonWorkspaceSyncBroker({ ...input, peerIdentityValidator,
        listenBroker: async config => {
          const broker = await listenWorkspaceSyncBroker(config);
          client = new WorkspaceSyncBrokerClient({ endpointPath: broker.socketPath,
            brokerInstanceId: broker.brokerInstanceId, launchNonce: broker.launchNonce,
            launchSecret: input.launchSecret, sidecarPid: process.pid });
          client.onCommand(async command => {
            commands.push(command);
            await options.onCommand?.(command);
            if (command.t === 'shutdown') { for (const id of [...connected.keys()]) disconnect(id); return null; }
            if (command.t === 'list') return { sessions: [...sessions.values()].sort((a, b) => a.identifier < b.identifier ? -1 : a.identifier > b.identifier ? 1 : 0), nextCursor: null };
            if (command.t === 'create') {
              const endpoint = (value: string) => ({ protocol: 'external' as const,
                host: value.replace('external://', ''), path: '' as const,
                state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } });
              const session: MutagenSessionSummaryV1 = { identifier: command.session.name, name: command.session.name,
                labels: command.session.labels, alpha: endpoint(command.session.alpha), beta: endpoint(command.session.beta),
                mode: command.session.mode, paused: true, status: 'watching', successfulCycles: 0, conflictCount: 0 };
              sessions.set(session.identifier, session);
              return session;
            }
            if (command.t === 'pause' || command.t === 'terminate') disconnect(command.sessionIdentifier);
            if (command.t === 'terminate') { sessions.delete(command.sessionIdentifier); return null; }
            if (!('sessionIdentifier' in command)) throw new Error(`Unexpected native command: ${command.t}`);
            const session = sessions.get(command.sessionIdentifier);
            if (!session) throw new Error('Native session is missing');
            if (command.t === 'get_policy') return { selection: 'all_files', patterns: [], nextCursor: null };
            if (command.t === 'list_conflicts') return { totalCount: 0, shownCount: 0, truncatedCount: 0, conflicts: [], nextCursor: null };
            if (command.t === 'flush' && options.keepsEndpointsConnected) {
              const streams = connected.get(session.identifier) ?? await Promise.all([session.alpha, session.beta].map(async endpoint => (await client!.openStream(endpoint.host)).stream));
              connected.set(session.identifier, streams);
              await Promise.all(streams.map(stream => new Promise<void>((resolve, reject) => {
                stream.once('data', () => resolve()); stream.once('error', reject); stream.write('native-sync-cycle'); })));
            } else if (command.t === 'flush') {
              // Both native engine endpoints consume their real admitted port;
              // each external agent OS boundary owns its filesystem effects.
              for (const endpoint of [session.alpha, session.beta]) {
                const pipe = await client!.openStream(endpoint.host);
                const settled = new Promise<void>((resolve, reject) => {
                  pipe.stream.on('data', () => undefined);
                  pipe.stream.once('end', resolve);
                  pipe.stream.once('error', reject);
                });
                pipe.stream.end('native-sync-cycle');
                await Promise.all([settled, pipe.done]);
              }
            }
            const updated = { ...session,
              paused: command.t === 'pause' ? true : command.t === 'resume' ? false : session.paused,
              successfulCycles: session.successfulCycles + (command.t === 'flush' ? 1 : 0) };
            sessions.set(updated.identifier, updated);
            return updated;
          });
          return broker;
        } });
      return { ...handle, command: async (request, signal, operationId) => {
        const result = await handle.command(request, signal, operationId);
        if (request.t === 'shutdown') finish?.();
        return result;
      } };
    },
    spawnSidecar: async () => {
      await client?.connectControl();
      const terminated = new Promise<{ type: 'exited'; code: number }>(resolve => {
        finish = () => resolve({ type: 'exited', code: 0 });
      });
      return { pid: process.pid, waitForTermination: () => terminated,
        stop: async () => { finish?.(); await client?.close(); } };
    },
  };
  return { factories, commands, openStream: async (endpointId: string) => {
    if (!client) throw new Error('Native control boundary is unavailable');
    return client.openStream(endpointId);
  } };
}

const plainAccountCurrentness = AccountEncryptionCurrentnessResponseSchema.parse({
  mode: 'plain',
  version: 1,
  settingsVersion: 1,
  signingKeyFingerprint: null,
  contentKeyFingerprint: null,
  updatedAt: 1,
  recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
});

export function workspaceSyncPlainAccountHttpResponse(url: string) {
  if (url.endsWith(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1)) return { status: 200, data: plainAccountCurrentness };
  if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: plainAccountCurrentness.updatedAt } };
  return undefined;
}

export async function composeBindChildSourcePhaseTestRuntime(options: Readonly<{
  socketIo: Readonly<{
    mockImplementation(implementation: (url: string, socketOptions?: { auth?: { token?: string } }) => ReturnType<typeof createApiSessionSocketStub>): unknown;
    mockReset(): unknown;
  }>;
  separateTargetParent?: boolean;
  /** Ordinary D owns the existing target row directly, without a managed Parent route. */
  ordinaryTarget?: boolean;
  /** Real Git worktree plus installed remote-seed ports, without lending Parent Account access. */
  gitWorktreeSeed?: boolean;
  remoteSeed?: boolean;
  /** Replace the native carrier with the target authority's real localhost ingress. */
  loopbackWorkspaceSync?: boolean;
  /** Real finite conflict payload publication/download through the loopback boundary. */
  resolutionTransfer?: boolean;
  missingTargetParents?: boolean;
  withTargetChildRuntime?: boolean;
  /** Separate installed target custody, exercising per-call keys rather than source Account codecs. */
  targetCredentials?: StoredCredentials;
  /** The source Account retains its WorkspaceRefs on the granted target Machine. */
  sourceAccountIncludesTargetRefs?: boolean;
  credentials?: StoredCredentials;
  sourceMachineId?: string;
  sourcePath?: string;
  targetPath?: string;
  readTargetSessionDirectories?: () => Iterable<string>;
  resolveSourceProjectRuntime?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['resolveProjectRuntime'];
  resolveTargetProjectRuntime?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['resolveProjectRuntime'];
  privateCheckout?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['privateCheckout'];
  agentIsolation?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['agentIsolation'];
  withScmRuntime?: boolean;
  /** Immutable mutagen-v0.18.1-happier.9 endpoint serialization (f02d01e8). */
  nativeEndpointSummary?: 'pinned-9';
  nativeCreateFailure?: Error;
  nativeListFailure?: Error;
  onReadinessPublished?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['onReadinessPublished'];
  /** Real broker + carrier admission, with .11 error wrapping at the native process boundary. */
  nativeCarrierRefusal?: boolean;
  /** Exercise an actual native error envelope after endpoint/grant admission. */
  nativeCarrierDialFailure?: boolean;
  useNativeSeedCarrier?: boolean;
  /** Real remote Home HTTP issuance; only the native addon and loopback socket are substituted. */
  nativeCarrierHome?: Pick<Parameters<typeof createWorkspaceMachineCarrierTunnelOpen>[0],
    'resolveTrustRoots' | 'readTargetMachine' | 'mintGrant'> & Readonly<{
      resolveVerifiedHomeId?: Parameters<typeof createWorkspaceMachineCarrierTunnelOpen>[0]['resolveVerifiedHomeId'];
      admitNativeTunnel: (input: Readonly<{ handshake: IrohMachineHandshakeV1; authenticatedRemoteEndpointId: string }>)
        => Promise<Readonly<{ port: number; localCapability: string }>>;
    }>;
  onNativeCreate?: () => Promise<void>;
  onNativeFlush?: () => void;
  onNativePause?: () => Promise<void>;
  /** Failure diagnostics observe real fixture awaits without replacing initialization. */
  onCompositionPhase?: (phase: string) => void;
  /** Seed historical filesystem state before the real production constructor runs. */
  prepareActiveServerDirectory?: (activeServerDir: string) => Promise<void>;
  /** Exercise the real Account row store through the supplied HTTP boundary. */
  projectRowsFromHttp?: boolean;
  /** Preserve installed projections per simulated process when two Accounts share this VM. */
  isolateInstalledProjectRows?: boolean;
  requesterOwnsSourceRow?: boolean;
  /** Home finite-policy boundary for real reservation/dependency scenarios. */
  workerRunAtMost?: number;
  serverId?: string;
  profileId?: string;
  parentServerId?: string;
  managedHomeId?: string;
  homeTarget?: ResolvedHomeTarget;
  parentHomeTarget?: ResolvedHomeTarget;
  readAdditionalHttpResponse?: (url: string, config?: AxiosRequestConfig) => Promise<Readonly<{ status: number; data: unknown }> | undefined>;
  readAdditionalHttpPostResponse?: (url: string, data: unknown, config?: AxiosRequestConfig) => Promise<Readonly<{ status: number; data: unknown }> | undefined>;
  handleAdditionalSocketAck?: (payload: unknown, token?: string) => Promise<unknown | undefined>;
  targetMachineRpcContent?: SocketRpcContent;
  callWorkspaceTargetPhase?: (descriptor: WorkspaceSyncTargetPhaseDescriptor, context: RpcHandlerContext) => Promise<unknown>;
  readExpectedMachineEndpoint?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['readExpectedMachineEndpoint'];
  callWorkspacePrepareBetween?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['callWorkspacePrepareBetween'];
  requesterMachineAdmissionBoundary?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['requesterMachineAdmissionBoundary'];
  callWorkspaceSeedExport?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['callWorkspaceSeedExport'];
}>) {
  const { socketIo } = options;
  const selectedContentPolicy = { ...contentPolicyInput,
    selection: options.gitWorktreeSeed ? 'git_worktree' as const : 'all_files' as const };
  const contentPolicy = { ...selectedContentPolicy, policyDigest: computeWorkspaceSyncPolicyDigest(selectedContentPolicy) };
  options.onCompositionPhase?.('filesystem and network fixture');
  if (options.projectRowsFromHttp) withdrawActiveProjectAccountRowsSnapshot();
  const serverId = options.serverId ?? 'srv_bind_child_home';
  const profileId = options.profileId ?? serverId;
  const parentServerId = options.parentServerId ?? serverId;
  const managedHomeId = options.managedHomeId ?? serverId;
  const homeServerUrl = 'https://bind-child-home.invalid';
  const defaultHomeDescriptor = options.homeTarget ? undefined : HomeConnectionDescriptorV1Schema.parse({
    v: 1, homeServerIdentityId: managedHomeId, canonicalServerUrl: homeServerUrl,
    revision: 1, endpoints: [{ kind: 'https', url: homeServerUrl }],
  });
  const previousProfile = (await readSettings()).servers?.[profileId];
  // Project Open resolves the Home by the exact saved profile (profile persistence is the
  // boundary); the daemon always runs with one.
  if (!options.homeTarget && defaultHomeDescriptor) {
    await updateSettings((current) => ({ ...current, servers: { ...current.servers, [profileId]: {
      id: profileId, name: profileId, serverUrl: homeServerUrl, webappUrl: homeServerUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 0,
      homeConnectionDescriptor: defaultHomeDescriptor } } }));
  }
  const defaultHomeTarget = defaultHomeDescriptor ? resolveHomeTargetFromDescriptor({ descriptor: defaultHomeDescriptor,
    authority: 'saved_profile', profile: { id: profileId, serverUrl: homeServerUrl, webappUrl: homeServerUrl,
      homeConnectionDescriptor: defaultHomeDescriptor },
  }) : undefined;
  // Explicit Home fixtures own their fresh same/foreign observation boundary.
  // Otherwise provide only the actual Home's canonical features response; the
  // fresh observer and all bind admission logic remain production-owned.
  let seedTransferLifecycle: import('@/machines/transfer/directTransferServerLifecycle').DirectTransferServerLifecycle | undefined;
  const fetchBoundary = options.homeTarget ? undefined : vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const endpoint = new URL(url);
    if ((options.gitWorktreeSeed || options.remoteSeed || options.resolutionTransfer) && endpoint.hostname === '127.0.0.1'
      && endpoint.pathname.startsWith('/machine-transfers/')) return await nativeFetch(input, init);
    if (!url.endsWith('/v1/features')) throw new Error(`Unexpected Home identity boundary: ${url}`);
    return new Response(JSON.stringify({ features: {}, capabilities: {
      serverIdentity: { serverIdentityId: managedHomeId },
    } }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const credentials = options.credentials ?? { token: [
    Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url'),
    'fixture-signature',
  ].join('.'), encryption: null };
  const targetCredentials = options.targetCredentials ?? credentials;
  const targetCustodianAccountId = readAccountIdFromToken(targetCredentials.token);
  if (!targetCustodianAccountId) throw new Error('The target fixture requires actual custodian credentials');
  const root = await mkdtemp(join(tmpdir(), 'happier-bind-child-source-phase-'));
  const sourcePath = options.sourcePath ?? join(root, 'parent-source');
  const targetPath = options.targetPath ?? (options.missingTargetParents ? join(root, 'worker', 'copies', 'parent-target') : join(root, 'parent-target'));
  const lockDirectory = join(root, 'root-custody');
  await mkdir(sourcePath);
  await writeFile(join(sourcePath, 'payload.txt'), 'before quiesce');
  if (options.gitWorktreeSeed) {
    const [{ execFile }, { promisify }] = await Promise.all([import('node:child_process'), import('node:util')]);
    const git = promisify(execFile);
    // Git is the real native process boundary. All writes are confined to the
    // fixture's newly created worktree; no repository/global identity changes.
    await git('git', ['-C', sourcePath, 'init']);
    await git('git', ['-C', sourcePath, 'add', 'payload.txt']);
    await git('git', ['-C', sourcePath, '-c', 'user.name=Workspace fixture', '-c', 'user.email=workspace-fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-m', 'Source workspace fixture']);
  }
  const sourceRef = { id: 'source-parent-ref', serverId, machineId: options.sourceMachineId ?? 'source-parent', rootPath: sourcePath, createdAtMs: 1 };
  const childRef = { id: 'actual-child-ref', serverId, machineId: 'source-child', rootPath: '/child/custom', createdAtMs: 1 };
  const childInstallationId = 'child-installation';
  const targetRef = { id: 'target-parent-ref', serverId,
    machineId: options.ordinaryTarget ? 'target-child' : options.separateTargetParent ? 'target-parent' : sourceRef.machineId,
    rootPath: targetPath, createdAtMs: 1 };
  const targetChildRef = options.ordinaryTarget ? targetRef
    : { id: 'target-child-ref', serverId, machineId: 'target-child', rootPath: '/target/custom', createdAtMs: 1 };
  const targetChildInstallationId = 'target-child-installation';
  const targetParentInstallationId = options.ordinaryTarget ? targetChildInstallationId : 'target-parent-installation';
  const projection: DevcontainerChildProjectionV1 = {
    relation: { managedMachineId: 'managed-source-child', managedMachineKind: 'devcontainer', parentMachineId: sourceRef.machineId },
    observation: { nativeResourceId: 'container-current', user: 'coder', workspaceFolder: childRef.rootPath,
      storage: { kind: 'bind', hostPath: sourcePath, childPath: childRef.rootPath } },
  };
  let nativeProjection = projection;
  const managedChild = {
    id: projection.relation.managedMachineId, homeId: managedHomeId, custodianAccountId: 'owner',
    controller: { machineId: sourceRef.machineId, installationId: 'parent-installation' },
    launch: { provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1, name: 'Child', choices: {} },
    resource: { contributionRef: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1, value: {}, devcontainerObservation: projection.observation },
    allocation: 'bound', creationState: 'active', enrolledMachineId: childRef.machineId,
    desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
  } satisfies ManagedMachineV1;
  const targetProjection: DevcontainerChildProjectionV1 = {
    relation: { managedMachineId: 'managed-target-child', managedMachineKind: 'devcontainer', parentMachineId: targetRef.machineId },
    observation: { nativeResourceId: 'target-container-current', user: 'coder', workspaceFolder: targetChildRef.rootPath,
      storage: { kind: 'bind', hostPath: targetPath, childPath: targetChildRef.rootPath } },
  };
  let nativeTargetProjection = targetProjection;
  let targetChildRetired = false;
  const managedTargetChild: ManagedMachineV1 & { controller: NonNullable<ManagedMachineV1['controller']> } = { ...managedChild,
    id: targetProjection.relation.managedMachineId,
    custodianAccountId: targetCustodianAccountId,
    controller: { machineId: targetRef.machineId, installationId: targetParentInstallationId },
    resource: { ...managedChild.resource!, devcontainerObservation: targetProjection.observation },
    enrolledMachineId: targetChildRef.machineId,
  };
  const snapshot: ActiveProjectAccountRowsSnapshot = createPlainProjectAccountRowsSnapshotFixture({
    workspaceRefs: [...new Map([...(options.requesterOwnsSourceRow ? [] : [sourceRef]), childRef, targetRef,
      ...(options.separateTargetParent ? [targetChildRef] : [])].map(ref => [ref.id, ref])).values()], relationships: [],
    graphRevision: 1, loadedAtMs: 1, organizations: [], rows: [], scopeKey: 'scope-1',
  });
  const handlers = new Map<string, (raw: unknown, context?: RpcHandlerContext) => unknown>();
  const seedExportFailures: string[] = [];
  const targetParentHandlers = new Map<string, (raw: unknown, context?: RpcHandlerContext) => unknown>();
  const registrar: RpcHandlerRegistrar = {
    registerHandler(method, handler) {
      // Network decoding supplies unknown input; the real registered handler owns schema validation.
      handlers.set(method, (raw, context) => handler(raw as Parameters<typeof handler>[0], context));
    },
  };
  const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const additional = await options.readAdditionalHttpResponse?.(url, config);
    if (additional !== undefined) return additional;
    const account = workspaceSyncPlainAccountHttpResponse(url);
    if (account) return account;
    const id = url.slice(url.lastIndexOf('/') + 1);
    const currentProjection = id === childRef.machineId ? projection
      : !options.ordinaryTarget && options.separateTargetParent && id === targetChildRef.machineId && !targetChildRetired ? targetProjection : null;
    const installationId = id === sourceRef.machineId ? 'parent-installation'
      : options.separateTargetParent && id === targetRef.machineId ? targetParentInstallationId
      : id === targetChildRef.machineId ? targetChildInstallationId : childInstallationId;
    return { status: 200, data: { machine: { id, active: id !== targetChildRef.machineId || !targetChildRetired,
      installationId, devcontainerChild: currentProjection,
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, metadataVersion: 1, daemonStateVersion: 0, daemonState: null,
      metadata: encodePlainMachineStoredContent({ host: id, platform: 'linux', homeDir: '/home/coder', username: 'coder',
        happyCliVersion: 'test', happyHomeDir: '/home/coder/.happier',
        ...(currentProjection ? { devcontainerChild: currentProjection } : {}) }) } } };
  });
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, data, config) => {
    const additional = await options.readAdditionalHttpPostResponse?.(url, data, config);
    if (additional !== undefined) return additional;
    if (url.endsWith('/machines/managed/actions/get')) return { status: 200,
      data: options.separateTargetParent && data && typeof data === 'object' && 'managedId' in data
        && data.managedId === managedTargetChild.id ? managedTargetChild : managedChild };
    throw new Error(`Unexpected HTTP boundary: ${url}`);
  });
  socketIo.mockImplementation((_url: string, socketOptions?: { auth?: { token?: string } }) => createApiSessionSocketStub({ emitWithAck: async (_event, payload, socket) => {
    const additional = await options.handleAdditionalSocketAck?.(payload, socketOptions?.auth?.token);
    if (additional !== undefined) return additional;
    if (!payload || typeof payload !== 'object' || !('method' in payload) || typeof payload.method !== 'string' || !('params' in payload)) {
      throw new Error('Invalid RPC boundary');
    }
    const content = payload.method.startsWith(`${targetRef.machineId}:`)
      ? options.targetMachineRpcContent ?? { mode: 'plain' as const }
      : { mode: 'plain' as const };
    const decoded = await socketRpcCodec.decodeRequestParams(content, payload.params, payload.method);
    if ((options.gitWorktreeSeed || options.remoteSeed || options.resolutionTransfer) && [RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
      RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE].some(method => payload.method === `${sourceRef.machineId}:${method}`)) {
      const method = payload.method.slice(sourceRef.machineId.length + 1);
      const receiver = handlers.get(method);
      if (!receiver) throw new Error(`Finite source export RPC was not registered: ${method}`);
      const result = await receiver(decoded.params);
      if (result && typeof result === 'object' && 'success' in result && result.success === false
        && 'error' in result && typeof result.error === 'string') seedExportFailures.push(result.error);
      return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) };
    }
    if (options.separateTargetParent && (payload.method.startsWith(`${targetRef.machineId}:daemon.workspaceSync.`)
      || payload.method === `${targetRef.machineId}:${RPC_METHODS.DAEMON_PROJECT_WORKER_DEPENDENCIES}`)) {
      const method = payload.method.slice(targetRef.machineId.length + 1);
      const receiver = targetParentHandlers.get(method);
      if (!receiver) throw new Error(`Physical target RPC was not registered: ${method}`);
      // This is the ambient custodian Account's actual network admission to P2,
      // intentionally distinct from the borrower granted only the source child.
      const receive = async (operation?: RpcHandlerContext['localActionContext']) => await receiver(decoded.params, { signal: new AbortController().signal,
        callerAuthority: 'present_user', machineAdmission: { actorAccountId: targetCustodianAccountId, custodianAccountId: targetCustodianAccountId,
          machineId: targetRef.machineId, installationId: options.ordinaryTarget ? targetChildInstallationId : targetParentInstallationId,
          role: 'manage', encryptionMode: content.mode },
        ...(operation ? { localActionContext: operation } : {}),
        verifyMachineAdmissionCurrent: async () => true });
      const result = 'continuation' in payload && payload.continuation === true && 'requestId' in payload && typeof payload.requestId === 'string'
        ? await withRelayedOperation(socket, { requestId: payload.requestId, method: payload.method }, receive) : await receive();
      return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) };
    }
    if (options.separateTargetParent && payload.method.startsWith(`${targetChildRef.machineId}:daemon.workspaceSync.`)) {
      // Home refuses the chosen-target first hop: borrower has no current D grant.
      return { ok: false, error: 'Chosen target admission is unavailable', errorCode: RPC_ERROR_CODES.FORBIDDEN };
    }
    if (!payload.method.endsWith('machines.managed.inspect')) throw new Error(`Unexpected native RPC: ${payload.method}`);
    if (!decoded.params || typeof decoded.params !== 'object'
      || !('homeId' in decoded.params) || decoded.params.homeId !== managedHomeId) {
      throw new Error('Native inspection did not use the captured immutable Home');
    }
    const targetInspect = options.separateTargetParent && decoded.params && typeof decoded.params === 'object'
      && 'managedId' in decoded.params && decoded.params.managedId === managedTargetChild.id;
    if (targetInspect && targetChildRetired) throw new Error('The target child container/socket is retired');
    const inspectedRow = targetInspect ? managedTargetChild : managedChild;
    const result = { machine: { ...inspectedRow,
      resource: { ...inspectedRow.resource!, devcontainerObservation: targetInspect ? nativeTargetProjection.observation : nativeProjection.observation },
      observation: { availability: 'present', observedAt: 1 } } };
    return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) };
  } }));
  const productions: Awaited<ReturnType<typeof createProductionDaemonWorkspaceSyncRuntime>>[] = [];
  const daemonRuntimes = new Map<string, DaemonWorkspaceSyncRuntime>();
  const nativeCarrierRuntimes = new Map<string, DaemonMachineIrohRuntime>();
  let sourceBrokerClient: WorkspaceSyncBrokerClient | undefined;
  let targetParent: Awaited<ReturnType<typeof createProductionDaemonWorkspaceSyncRuntime>> | undefined;
  let parentManagedWorkspaceSync: DaemonWorkspaceSyncRuntime['managedWorkspaceSync'] | undefined;
  let pluginRuntimeLease: PluginRuntimeRegistryLease | undefined;
  let finishInitialization = () => {};
  const initializationSettled = new Promise<void>(resolve => { finishInitialization = resolve; });
  onTestFinished(async () => {
    // A timed-out test does not cancel its pending constructor. Join that exact
    // initialization before stopping its runtimes or withdrawing its boundaries.
    await initializationSettled;
    try {
      await seedTransferLifecycle?.stop();
      const results = await Promise.allSettled(productions.map(production => production.stop()));
      const failures: unknown[] = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, 'Workspace Sync fixture runtime teardown failed');
    } finally {
      get.mockRestore(); post.mockRestore(); socketIo.mockReset(); fetchBoundary?.mockRestore();
      if (options.projectRowsFromHttp) withdrawActiveProjectAccountRowsSnapshot();
      try {
        await pluginRuntimeLease?.release();
      } finally {
        try {
          await rm(root, { recursive: true, force: true });
        } finally {
          if (!options.homeTarget && defaultHomeDescriptor) {
            // This fixture's disposable test Home can reuse the active profile.
            // Restore only its entry after all installed clients have stopped.
            await updateSettings(current => {
              const servers = { ...current.servers };
              if (previousProfile) servers[profileId] = previousProfile;
              else delete servers[profileId];
              return { ...current, servers };
            });
          }
        }
      }
    }
  });
  try {
  if (options.gitWorktreeSeed || options.remoteSeed || options.resolutionTransfer) {
    const { createDirectTransferServerLifecycle } = await import('@/machines/transfer/directTransferServerLifecycle');
    seedTransferLifecycle = createDirectTransferServerLifecycle({ bindPort: 0,
      listenerClasses: ['loopback_http'] });
  }
  if (options.withScmRuntime || options.gitWorktreeSeed) {
    // Real seed materialization acquires the authoritative daemon lease. SCM's
    // canonical owner demands every declared backend and hosting provider, so
    // admit those exact public plugin occurrences, not just Git/Sapling.
    options.onCompositionPhase?.('SCM runtime lease acquisition');
    pluginRuntimeLease = await acquireWorkspaceSyncTestScmRuntime(options.onCompositionPhase);
  }
  let seedGrantCount = 0;
  const seedCarrierKey = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(102)), secretKey: new Uint8Array(32).fill(102) };
  const seedCarrierTrustRoots = [{ keyId: 'seed-carrier-key', publicKey: Buffer.from(seedCarrierKey.publicKey).toString('base64url') }];
  const seedEndpointId = (machineId: string) => (machineId === sourceRef.machineId ? 'a' : 'b').repeat(64);
  const transferLifecycles = new Map<string, import('@/machines/transfer/directTransferServerLifecycle').DirectTransferServerLifecycle>();
  const exporterAdmissionApps = new Map<string, ReturnType<typeof createPeerMediationLoopbackApp>>();
  /** The exporting Machine's own admission route in front of its own transfer lifecycle. */
  const admitAtExporter = async (exporterMachineId: string, handshake: IrohMachineHandshakeV1) => {
    let admissionApp = exporterAdmissionApps.get(exporterMachineId);
    if (!admissionApp) {
      const app = createPeerMediationLoopbackApp({
        nowMs: Date.now, trustRoots: seedCarrierTrustRoots,
        expected: { accountId: exporterMachineId === sourceRef.machineId ? readAccountIdFromToken(credentials.token)! : targetCustodianAccountId, machineId: exporterMachineId,
          flowKind: 'bounded_transfer', routeKind: 'loopback_direct', endpointFingerprint: 'loopback-endpoint' },
        irohMachineAdmission: { localEndpointId: seedEndpointId(exporterMachineId), role: 'acceptor', allowedFlows: ['finite_transfer'],
          resolveApplicationTarget: async ({ handshake: admitted, signal }) => {
            const lifecycle = transferLifecycles.get(exporterMachineId);
            if (!lifecycle) throw new Error('The exporting transfer lifecycle is unavailable');
            return await lifecycle.resolveFiniteTransferApplicationTarget(admitted.grant.payload.grantId, signal,
              { homeId: managedHomeId, accountId: admitted.accountId });
          } },
      });
      admissionApp = app;
      exporterAdmissionApps.set(exporterMachineId, app);
      onTestFinished(async () => { await app.close(); });
    }
    const response = await admissionApp.inject({ method: 'POST', url: IROH_MACHINE_ADMISSION_PATH, payload: handshake,
      headers: { [IROH_MACHINE_REMOTE_ENDPOINT_HEADER]: handshake.initiator.endpointId } });
    if (response.statusCode !== 204) throw Object.assign(new Error('Carrier admission refused'), { status: response.statusCode });
    const capability = response.headers[IROH_MACHINE_APPLICATION_CAPABILITY_HEADER.toLowerCase()];
    return { port: Number(response.headers[IROH_MACHINE_APPLICATION_PORT_HEADER.toLowerCase()]),
      ...(typeof capability === 'string' ? { localCapability: capability } : {}) };
  };
  const signSeedCarrierGrant = ({ kind, ttlMs, ...binding }: DirectRouteGrantRequestV2, accountId: string): SignedDirectRouteGrantV2 => {
    const now = Date.now();
    const payload = { ...binding, grantId: `seed-carrier-grant-${++seedGrantCount}`, accountId, iat: now, exp: now + ttlMs,
      aud: 'happier-daemon-route-grant' as const, proofKind: kind };
    return { payload, signature: { keyId: 'seed-carrier-key', alg: 'ml-dsa-65',
      valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createDirectRouteGrantSigningInputV2(payload)), seedCarrierKey.secretKey)).toString('base64url') } };
  };
  /** Home answers an admitted export with the grant that opens its carrier; the receiver dials the exporter. */
  const mintAdmittedSeedCarrier = (carrierPublicKey: string, exporter: 'source' | 'target' = 'source') => {
    const [exporterId, receiverId, custodianToken] = exporter === 'source' ? [sourceRef.machineId, targetRef.machineId, credentials.token]
      : [targetRef.machineId, sourceRef.machineId, targetCredentials.token];
    const endpointId = seedEndpointId(exporterId);
    return WorkspaceSyncSeedCarrierV1Schema.parse({ endpoint: { endpointId, directAddresses: ['127.0.0.1:7777'] },
      grant: signSeedCarrierGrant({ v: 2, kind: 'ephemeral_ml_dsa_65', ephemeralPublicKeyBase64Url: carrierPublicKey,
        machineId: exporterId, flowKind: 'bounded_transfer', routeKind: 'iroh_peer', endpointFingerprint: endpointId,
        ttlMs: DIRECT_ROUTE_GRANT_TTL_MS.finiteTransferCarrier, scope: { kind: 'bounded_transfer', mode: 'carrier' },
        iroh: { operationKind: 'finite_transfer',
          initiator: { kind: 'machine', machineId: receiverId, endpointId: seedEndpointId(receiverId) },
          target: { machineId: exporterId, endpointId } } }, readAccountIdFromToken(custodianToken)!) });
  };
  /** The real opener and the exporter's real admission. Only the native stream between them is replaced. */
  const createSeedCarrier = (machineId: string, accountId: string) => {
    async function openTunnel(request: MachineCarrierTransportOpenInput): Promise<never> {
      if (request.flow !== 'finite_transfer') throw new Error('The seed carrier only moves finite transfers');
      // Like the native finite tunnel, every local connection asks the exporter for its own admission.
      // One object serves both overloads: a finite tunnel has no local capability.
      return { ...await startAdmittedTransferTcpProxy(() => admitAtExporter(
        request.remoteEndpointId === seedEndpointId(sourceRef.machineId) ? sourceRef.machineId : targetRef.machineId, request.handshake)), remoteEndpointId: request.remoteEndpointId } as never;
    }
    return createWorkspaceMachineCarrierTunnelOpen({ accountId, localMachineId: machineId,
      runtime: { ...unopenedNativeRuntime(seedEndpointId(machineId)), openTunnel },
      resolveTrustRoots: () => seedCarrierTrustRoots,
      resolveVerifiedHomeId: async () => managedHomeId,
      readTargetMachine: async id => ({ id, operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
        irohMachineEndpoint: { protocolVersions: [1], endpointId: seedEndpointId(id), directAddresses: ['127.0.0.1:7777'] } } }),
      // Like Home: only the exporting Machine's own custodian gets an ordinary route to its transfer listener.
      mintGrant: async request => {
        const custodianAccountId = request.machineId === sourceRef.machineId ? readAccountIdFromToken(credentials.token) : targetCustodianAccountId;
        if (accountId !== custodianAccountId) throw Object.assign(new Error('Peer mediation route grant is unavailable: route_unavailable'),
          { code: 'peer_unavailable', reasonCode: 'route_unavailable' });
        return signSeedCarrierGrant(request, accountId);
      },
    });
  };
  const workerAdmissions = new Map<string, ReturnType<typeof createProjectWorkerAdmission>>();
  async function compose(machineId: string, construct?: (create: () => ReturnType<typeof createProductionDaemonWorkspaceSyncRuntime>) => ReturnType<typeof createProductionDaemonWorkspaceSyncRuntime>) {
    const workerAdmission = createProjectWorkerAdmission({ machineId, admissionDrain: createDaemonAdmissionDrain(),
      readPolicy: async () => options.workerRunAtMost === undefined ? { status: 'unavailable' }
        : { status: 'ready', policy: { accepting: true, runAtMost: options.workerRunAtMost }, source: 'stored', metadataVersion: 1 } });
    workerAdmissions.set(machineId, workerAdmission);
    const targetMachine = options.separateTargetParent && [targetRef.machineId, targetChildRef.machineId].includes(machineId);
    const machineCredentials = targetMachine ? targetCredentials : credentials;
    const accountServerId = machineId === childRef.machineId ? serverId : parentServerId;
    const localHomeTarget = machineId === childRef.machineId ? options.homeTarget ?? defaultHomeTarget
      : options.parentHomeTarget ?? options.homeTarget ?? defaultHomeTarget;
    if (!localHomeTarget) throw new Error('Workspace Sync fixture requires its captured Home target');
    // Captured local profiles own credentials and daemon state, not Account
    // WorkspaceRef identity. Those refs retain the immutable public Home id.
    const localProfileId = localHomeTarget?.profileId ?? accountServerId;
    const accountSnapshot = options.targetCredentials ? { ...snapshot,
      workspaceRefs: snapshot.workspaceRefs.filter(ref => targetMachine
        ? [targetRef.machineId, targetChildRef.machineId].some(id => id === ref.machineId)
        : options.sourceAccountIncludesTargetRefs || [sourceRef.machineId, childRef.machineId].some(id => id === ref.machineId)) } : snapshot;
    const localSnapshot = localHomeTarget || accountServerId === serverId ? accountSnapshot : { ...accountSnapshot,
      workspaceRefs: accountSnapshot.workspaceRefs.map(ref => ({ ...ref, serverId: accountServerId })) };
    const sessions = new Map<string, MutagenSessionSummaryV1>();
    const nativeChanges = createMutagenChangeWaitBoundary();
    const nativeSummary = (session: MutagenSessionSummaryV1) => {
      if (options.nativeEndpointSummary !== 'pinned-9') return session;
      // Real native producer: pkg/externalbroker/engine.go at f02d01e8,
      // sessionEndpointSummary and summarizeSession. Problem counts are absent.
      const endpoint = ({ state, ...address }: MutagenSessionSummaryV1['alpha']) => ({
        ...address, connected: state?.connected ?? false, scanned: state?.scanned ?? false,
      });
      return { ...session, alpha: endpoint(session.alpha), beta: endpoint(session.beta) };
    };
    let endSidecar: (() => void) | undefined;
    const command = async (input: MutagenControlCommandV1, signal?: AbortSignal): Promise<unknown> => {
      if (input.t === 'wait_for_change') {
        if (!signal) throw new Error('Native change wait requires cancellation');
        return { stateIndex: await nativeChanges.waitForChange(input.previousStateIndex, signal) };
      }
      if (input.t === 'shutdown') return null;
      if (input.t === 'list' && options.nativeListFailure) throw options.nativeListFailure;
      if (input.t === 'list') return { sessions: [...sessions.values()].sort((a, b) => a.identifier < b.identifier ? -1 : a.identifier > b.identifier ? 1 : 0).map(nativeSummary), nextCursor: null };
      if (input.t === 'create') {
        await options.onNativeCreate?.();
        // Pinned Go SendResult carries OS diagnostics as message, with engine_unavailable as its IPC code.
        if (options.nativeCreateFailure) throw new BrokerProtocolError('engine_unavailable', options.nativeCreateFailure.message);
        const endpoint = (value: string) => ({ protocol: 'external' as const, host: value.replace('external://', ''), path: '' as const,
          state: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } });
        const session: MutagenSessionSummaryV1 = { identifier: input.session.name, name: input.session.name,
          labels: input.session.labels, alpha: endpoint(input.session.alpha), beta: endpoint(input.session.beta),
          mode: input.session.mode, paused: true, status: 'watching', successfulCycles: 0, conflictCount: 0 };
        sessions.set(session.identifier, session);
        nativeChanges.change();
        return nativeSummary(session);
      }
      const session = sessions.get(input.sessionIdentifier);
      if (input.t === 'terminate') { if (sessions.delete(input.sessionIdentifier)) nativeChanges.change(); return null; }
      if (!session) throw new Error(`Mutagen session missing: ${input.sessionIdentifier}`);
      if (input.t === 'get_policy') return { selection: contentPolicy.selection, patterns: [], nextCursor: null };
      if (input.t === 'diagnose_selection') return { status: 'unknown', reason: 'selection_unavailable' };
      if (input.t === 'list_conflicts') return { totalCount: 0, shownCount: 0, truncatedCount: 0, conflicts: [], nextCursor: null };
      if (input.t === 'flush') {
        // The sidecar is the genuine OS copy boundary. Paths remain resolved by the real controller/target owners.
        const owner = daemonRuntimes.get(machineId)?.managedWorkspaceSync;
        if (!(owner instanceof WorkspaceSyncController)) throw new Error('Native controller is unavailable');
        const operationId = session.labels['external.relationship_id'];
        const alpha = await owner.resolveWorkspaceRef(session.labels['external.alpha_workspace_ref_id']!, operationId);
        const beta = await owner.resolveWorkspaceRef(session.labels['external.beta_workspace_ref_id']!, operationId);
        if (!alpha || !beta || machineId !== sourceRef.machineId) throw new Error('Copy was dispatched outside the physical source controller');
        await copyFile(join(alpha.rootPath, 'payload.txt'), join(beta.rootPath, 'payload.txt'));
        options.onNativeFlush?.();
      }
      if (input.t === 'pause' && !session.paused) await options.onNativePause?.();
      const next = { ...session, paused: input.t === 'pause' ? true : input.t === 'resume' ? false : session.paused,
        successfulCycles: session.successfulCycles + (input.t === 'flush' ? 1 : 0) };
      sessions.set(next.identifier, next);
      if (next.paused !== session.paused || next.successfulCycles !== session.successfulCycles) nativeChanges.change();
      return nativeSummary(next);
    };
    let brokerClient: WorkspaceSyncBrokerClient | undefined;
    let installedSnapshot: ActiveProjectAccountRowsSnapshot | null = null;
    const overrides: Partial<ProductionDaemonWorkspaceSyncFactories> = {
      ...(!options.projectRowsFromHttp ? { getProjectSnapshot: () => localSnapshot, subscribeProjectSnapshot: () => () => undefined } : {}),
      ...(options.isolateInstalledProjectRows ? {
        getProjectSnapshot: () => installedSnapshot,
        subscribeProjectSnapshot: listener => subscribeActiveProjectAccountRowsSnapshot((_previous, next) => {
          if (!next || next.scopeKey !== installedSnapshot?.scopeKey) return;
          const previous = installedSnapshot;
          installedSnapshot = next;
          listener(previous, next);
        }),
      } satisfies Pick<ProductionDaemonWorkspaceSyncFactories, 'getProjectSnapshot' | 'subscribeProjectSnapshot'> : {}),
      resolveRootOwnershipDirectory: () => lockDirectory,
      stopRetainedNativeProcesses: async () => undefined,
      // Retain the real daemon/controller/Mutagen adapter; substitute only artifact and process boundaries.
      createDaemonRuntime: deps => {
        const runtime = createDaemonWorkspaceSyncRuntime({ ...deps,
          resolveInstalledComponentPaths: () => ({ currentPath: '/fixture-engine', resolvedCurrentPath: '/fixture-engine' }),
          resolveArtifactPaths: () => ({ managerPath: '/fixture-engine/manager', agentPath: '/fixture-engine/agent' }),
          assertArtifactPayload: () => ({ engineVersion: '0.18.1', protocolEpoch: 'external-stream-v1' }),
        });
        daemonRuntimes.set(machineId, runtime);
        if (machineId === sourceRef.machineId) parentManagedWorkspaceSync = runtime.managedWorkspaceSync;
        return runtime;
      },
      createBroker: options.nativeCarrierRefusal || options.nativeCarrierHome || options.loopbackWorkspaceSync ? async input => {
        // Only the OS peer-identity observation and native command process are
        // substituted. Admission, IPC, lifecycle and controller wiring stay real.
        const peerIdentityValidator = createWorkspaceSyncPeerIdentityValidator({
          resolveExecutable: () => '/fixture-peer-identity',
          observe: async () => ({ pid: process.pid, uid: process.getuid!(), gid: process.getgid!() }),
        });
        peerIdentityValidator.setExpectedSidecarPid(process.pid);
        const handle = await createDaemonWorkspaceSyncBroker({ ...input, peerIdentityValidator,
          listenBroker: async config => {
            const broker = await listenWorkspaceSyncBroker(config);
            const client = new WorkspaceSyncBrokerClient({ endpointPath: broker.socketPath,
              brokerInstanceId: broker.brokerInstanceId, launchNonce: broker.launchNonce,
              launchSecret: input.launchSecret, sidecarPid: process.pid });
            brokerClient = client;
            if ((options.loopbackWorkspaceSync || options.nativeCarrierHome) && machineId === sourceRef.machineId) sourceBrokerClient = client;
            client.onCommand(async (request, signal) => {
              if (request.t === 'resume') {
                const session = sessions.get(request.sessionIdentifier);
                if (!session) throw new Error('Native session is missing');
                try {
                  const pipe = await client.openStream(session.beta.host);
                  if (options.nativeCarrierHome || options.loopbackWorkspaceSync) pipe.stream.end();
                } catch {
                  // broker_client.go at 0139d675 discards BrokerCode on an
                  // open_data refusal, then SendResult emits engine_unavailable.
                  throw new BrokerProtocolError('engine_unavailable', 'Native command failed');
                }
              }
              return await command(request, signal);
            });
            return broker;
          } });
        return { ...handle, command: async (request, signal, operationId) => {
          const result = await handle.command(request, signal, operationId);
          // The simulated native process exits after its shutdown ACK has
          // arrived, matching the real process boundary rather than racing it.
          if (request.t === 'shutdown') endSidecar?.();
          return result;
        } };
      } : async () => ({ bootstrapDescriptor: new Uint8Array([1]), waitForReady: async () => undefined,
        command: async (request, signal) => {
          const result = await command(request, signal);
          if (request.t === 'shutdown') endSidecar?.();
          return result;
        },
        close: async () => undefined }),
      spawnSidecar: async () => {
        await brokerClient?.connectControl();
        const terminated = new Promise<{ type: 'exited'; code: number }>(resolve => { endSidecar = () => resolve({ type: 'exited', code: 0 }); });
        return { pid: process.pid, waitForTermination: async () => await terminated, stop: async () => {
          endSidecar?.(); await brokerClient?.close();
        } };
      },
      launchLocalAgent: async () => ({ stream: new PassThrough(), stop: async () => undefined }),
    };
    // Each Machine reads payloads through its own transfer lifecycle, as the daemon does.
    let transferLifecycle = machineId === sourceRef.machineId ? seedTransferLifecycle : undefined;
    if (seedTransferLifecycle && !transferLifecycle) {
      const { createDirectTransferServerLifecycle } = await import('@/machines/transfer/directTransferServerLifecycle');
      const lifecycle = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
      transferLifecycle = lifecycle;
      onTestFinished(async () => { await lifecycle.stop(); });
    }
    if (transferLifecycle) transferLifecycles.set(machineId, transferLifecycle);
    const openSeedCarrier = createSeedCarrier(machineId, readAccountIdFromToken(machineCredentials.token)!);
    async function openSeedTunnel(request: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'file_transfer' }>): Promise<FiniteTransferMachineTunnel>;
    async function openSeedTunnel(request: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'workspace_sync' }>): Promise<WorkspaceSyncMachineTunnel>;
    async function openSeedTunnel(request: WorkspaceSyncMachineTunnelOpenInput): Promise<FiniteTransferMachineTunnel | WorkspaceSyncMachineTunnel> {
      if (request.flow === 'workspace_sync') {
        if (!options.loopbackWorkspaceSync || !targetParent) throw new Error('The loopback Sync target is unavailable');
        const ingress = await targetParent.acquireWorkspaceSyncMachineIngress(request);
        return { localPort: ingress.port, localCapability: ingress.localCapability, observedPath: 'direct', close: ingress.close };
      }
      const other = machineId === sourceRef.machineId ? targetRef.machineId : sourceRef.machineId;
      expect(request).toMatchObject({ sourceMachineId: machineId, targetMachineId: other, flow: 'file_transfer' });
      return await openSeedCarrier(request);
    }
    const signingKeyPair = options.nativeCarrierDialFailure ? { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(101)), secretKey: new Uint8Array(32).fill(101) } : undefined;
    const localEndpointId = (machineId === sourceRef.machineId ? 'a' : 'b').repeat(64);
    const remoteEndpointId = (machineId === sourceRef.machineId ? 'b' : 'a').repeat(64);
    const unexpectedNativeOperation = async (): Promise<never> => { throw new Error('Unexpected native operation'); };
    const nativeRuntime = options.nativeCarrierDialFailure || options.nativeCarrierHome ? await createDaemonMachineIrohRuntime({
      happyHomeDir: join(root, machineId), identity: 'ephemeral',
      relayConfig: { relayPolicy: 'disabled', relayUrls: [] },
      // The C ABI addon is the external boundary. Its real TypeScript codec,
      // runtime, carrier verification and broker wiring all remain installed.
      native: createIrohNodeNativeModule({
        getAvailability: () => ({ available: true, os: 'linux', arch: 'x64', engine: 'fixture', surface: [] }),
        createEndpoint: async () => JSON.stringify({ ok: true, result: { endpointHandle: 'source-endpoint', endpointId: localEndpointId,
          relayMode: 'disabled', relayPolicy: 'disabled', relayUrls: [], capProfile: 'machineBulk' } }),
        getEndpointStatus: async () => JSON.stringify({ ok: true, result: { endpointHandle: 'source-endpoint', endpointId: localEndpointId,
          relayMode: 'disabled', relayPolicy: 'disabled', relayUrls: [], capProfile: 'machineBulk', directAddresses: [], active: true } }),
        startMachineTunnel: async requestJson => {
          if (!options.nativeCarrierHome) return JSON.stringify({ ok: false,
            error: { code: 'transport-unavailable', message: 'machine transport is unavailable' } });
          const request: unknown = JSON.parse(requestJson);
          if (!request || typeof request !== 'object' || !('handshakeJson' in request)
            || typeof request.handshakeJson !== 'string') throw new Error('Native machine handshake is unavailable');
          const handshake = IrohMachineHandshakeV1Schema.parse(JSON.parse(request.handshakeJson));
          const target = await options.nativeCarrierHome.admitNativeTunnel({ handshake, authenticatedRemoteEndpointId: localEndpointId });
          return JSON.stringify({ ok: true, result: { machineTunnelId: 'workspace-carrier', endpointHandle: 'source-endpoint',
            localPort: target.port, localCapability: target.localCapability, connectionActive: true,
            remoteEndpointId, observedPath: 'direct', startedAtMs: 1, lastErrorCode: null } });
        },
        stopMachineTunnel: async () => JSON.stringify({ ok: true, result: null }),
        shutdownEndpoint: async () => JSON.stringify({ ok: true, result: null }),
        startHomeAcceptor: unexpectedNativeOperation, stopHomeAcceptor: unexpectedNativeOperation,
        ensureHomeTunnel: unexpectedNativeOperation, releaseHomeTunnel: unexpectedNativeOperation,
        getTunnelStatus: unexpectedNativeOperation, startMachineAcceptor: unexpectedNativeOperation,
        stopMachineAcceptor: unexpectedNativeOperation, getMachineAcceptorStatus: unexpectedNativeOperation,
        startMachineHttpTunnel: unexpectedNativeOperation,
        getMachineTunnelStatus: unexpectedNativeOperation,
      }),
    }) : undefined;
    if (nativeRuntime) {
      if (!nativeRuntime.available) throw new Error('The native boundary fixture failed to initialize');
      nativeCarrierRuntimes.set(machineId, nativeRuntime);
      onTestFinished(async () => await nativeRuntime.shutdown());
    }
    const createFixtureCarrier = (accountId: string) => createWorkspaceMachineCarrierTunnelOpen({
      accountId, localMachineId: machineId,
      runtime: nativeRuntime?.available ? nativeRuntime : unopenedNativeRuntime('a'.repeat(64)),
      resolveVerifiedHomeId: async () => managedHomeId,
      resolveTrustRoots: () => signingKeyPair ? [{ keyId: 'carrier-key', publicKey: Buffer.from(signingKeyPair.publicKey).toString('base64url') }] : [],
      readTargetMachine: async id => ({ id, ...(options.nativeCarrierDialFailure ? {
        operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
          irohMachineEndpoint: { protocolVersions: [1], endpointId: 'b'.repeat(64), directAddresses: ['127.0.0.1:7777'] },
        },
      } : {}) }),
      mintGrant: async request => {
        if (!signingKeyPair) throw new Error('Grant must not be requested without target authority');
        const { kind, ttlMs, ...binding } = request;
        const now = Date.now();
        const payload = { ...binding, grantId: 'carrier-grant', accountId: 'owner', iat: now, exp: now + ttlMs,
          aud: 'happier-daemon-route-grant' as const, proofKind: kind };
        return { payload, signature: { keyId: 'carrier-key', alg: 'ml-dsa-65' as const,
          valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createDirectRouteGrantSigningInputV2(payload)), signingKeyPair.secretKey)).toString('base64url') } };
      },
      ...options.nativeCarrierHome,
    });
    const unavailableCarrier = options.nativeCarrierRefusal || options.nativeCarrierHome
      ? createFixtureCarrier(options.nativeCarrierHome ? readAccountIdFromToken(machineCredentials.token)! : 'owner') : undefined;
    const createFixtureTunnel = (carrier: typeof unavailableCarrier) => {
      async function open(request: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'file_transfer' }>): Promise<FiniteTransferMachineTunnel>;
      async function open(request: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'workspace_sync' }>): Promise<WorkspaceSyncMachineTunnel>;
      async function open(request: WorkspaceSyncMachineTunnelOpenInput): Promise<FiniteTransferMachineTunnel | WorkspaceSyncMachineTunnel> {
        if (request.flow === 'file_transfer') {
          return await (options.useNativeSeedCarrier && carrier ? carrier(request) : openSeedTunnel(request));
        }
        if (!carrier) throw new Error('Fixture workspace carrier is unavailable');
        return await carrier(request);
      }
      return open;
    };
    const openFixtureTunnel = createFixtureTunnel(unavailableCarrier);
    const productionInput = { happyHomeDir: join(root, machineId),
      ...(targetMachine ? { readTrackedSessionDirectories: options.readTargetSessionDirectories } : {}),
      resolveProjectRuntime: machineId === sourceRef.machineId ? options.resolveSourceProjectRuntime : options.resolveTargetProjectRuntime,
      readProjectWorkerDependencies: (workspaceRefId: string, relationshipId?: string) =>
        workerAdmission.dependencies({ workspaceRefId, relationshipId }),
      activeServerDir: join(root, machineId, 'servers', localProfileId), activeServerId: localProfileId, localMachineId: machineId,
      releaseChannel: 'publicdev' as const, credentials: machineCredentials,
      isCurrent: async () => true,
      ...(options.onReadinessPublished ? { onReadinessPublished: options.onReadinessPublished } : {}),
      ...(machineId === sourceRef.machineId && options.privateCheckout ? { privateCheckout: options.privateCheckout } : {}),
      ...(machineId === sourceRef.machineId && options.agentIsolation ? { agentIsolation: options.agentIsolation } : {}),
      ...(localHomeTarget ? { homeTarget: localHomeTarget } : {}),
      ...(options.callWorkspaceTargetPhase ? { callWorkspaceTargetPhase: options.callWorkspaceTargetPhase } : {}),
      ...(options.readExpectedMachineEndpoint ? { readExpectedMachineEndpoint: options.readExpectedMachineEndpoint } : {}),
      ...(options.callWorkspacePrepareBetween ? { callWorkspacePrepareBetween: options.callWorkspacePrepareBetween } : {}),
      ...(options.callWorkspaceSeedExport ? { callWorkspaceSeedExport: options.callWorkspaceSeedExport } : {}),
      ...(options.nativeCarrierHome ? { createRequesterMachineCarrierTunnel: ({ accountId }: Readonly<{ accountId: string }>) =>
        createFixtureTunnel(createFixtureCarrier(accountId)) }
        // Taking the TARGET's version: the SOURCE opens the way to it as the person who linked them.
        : options.resolutionTransfer && options.remoteSeed ? {
          createRequesterMachineCarrierTunnel: ({ accountId }: Readonly<{ accountId: string }>) => createSeedCarrier(machineId, accountId) } : {}),
      ...(machineId === sourceRef.machineId && options.requesterMachineAdmissionBoundary ? { requesterMachineAdmissionBoundary: options.requesterMachineAdmissionBoundary } : {}),
      ...(transferLifecycle ? {
        requestDirectTransferPayloadFile: transferLifecycle.requestPayloadFile,
        // Replace only the native stream. Carrier opening and admission, publication,
        // on-demand blob authorization and file materialization remain real.
        openMachineCarrierTunnel: options.nativeCarrierRefusal || options.nativeCarrierHome ? openFixtureTunnel : openSeedTunnel,
      } : {}) };
    const production = await runWithServerHttpBaseUrl(localHomeTarget.applicationUrl, async () => {
      if (options.projectRowsFromHttp) {
        options.onCompositionPhase?.(`Project row read for ${machineId}`);
        installedSnapshot = await readProjectAccountRows({
          credentials: machineCredentials, serverId: localProfileId, publication: 'installed' });
      }
      options.onCompositionPhase?.(`Production runtime construction for ${machineId}`);
      await options.prepareActiveServerDirectory?.(productionInput.activeServerDir);
      const create = () => createProductionDaemonWorkspaceSyncRuntime(productionInput, overrides);
      return await (construct ? construct(create) : create());
    });
    production.start();
    productions.push(production);
    return production;
  }
  let parent = await compose(sourceRef.machineId);
  if (!parentManagedWorkspaceSync) throw new Error('The physical source managed Sync runtime is unavailable');
  const registerSeedExport = async (rpcHandlerManager: RpcHandlerRegistrar, exporter: 'source' | 'target' = 'source') => {
    const lifecycle = transferLifecycles.get(exporter === 'target' ? targetRef.machineId : sourceRef.machineId);
    if (!lifecycle) return;
    const readService = () => {
      const production = exporter === 'target' ? targetParent : parent;
      if (!production) throw new Error('The exporting runtime is unavailable');
      return production.workspaceSync;
    };
    const prepareSourceSeedExport = readService().prepareSourceSeedExport;
    if (!prepareSourceSeedExport) throw new Error('The source seed owner is unavailable');
    const [{ registerMachineDirectTransferExportRpcHandlers }, { prepareWorkspaceSyncSeedExport }] = await Promise.all([
      import('@/api/machine/rpcHandlers.directTransferExports'), import('@/machines/transfer/prepareWorkspaceSyncSeedExport'),
    ]);
    registerMachineDirectTransferExportRpcHandlers({ rpcHandlerManager, prepareExportSession: async (request, _filesystemScope, context) => {
      if (request.t === 'workspace_sync_resolution_v1' && options.resolutionTransfer) {
        const prepare = readService().prepareConflictResolutionExport;
        if (!prepare) throw new Error('The source conflict capture owner is unavailable');
        const { t: _kind, ...input } = request;
        const prepared = await prepare(input, context);
        const published = await lifecycle.publishTransferWhenReady({ transferId: input.operationId,
          payloadSource: prepared.payloadSource, onDemandScope: prepared.onDemandScope });
        return { ...published, sizeBytes: prepared.payloadSource.sizeBytes, manifestHash: prepared.payloadSource.manifestHash };
      }
      if (request.t !== 'workspace_sync_seed_v1') throw new Error('This source fixture only publishes admitted workspace seeds');
      return await prepareWorkspaceSyncSeedExport({ lifecycle, request, prepareSourceSeedExport });
    }, releaseExportSession: transferId => { lifecycle.clearPublishedTransfer(transferId); } });
  };
  await registerSeedExport(registrar);
  registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: registrar, service: parent.workspaceSync });
  const child = await compose(childRef.machineId);
  targetParent = options.separateTargetParent && !options.ordinaryTarget ? await compose(targetRef.machineId) : undefined;
  const targetChild = options.withTargetChildRuntime ? await compose(targetChildRef.machineId) : undefined;
  const physicalTarget = targetParent ?? (options.ordinaryTarget ? targetChild : undefined);
  if (physicalTarget) registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: { registerHandler(method, handler) {
    targetParentHandlers.set(method, (raw, context) => handler(raw as Parameters<typeof handler>[0], context));
  } }, service: physicalTarget.workspaceSync });
  const rootOwner = createWorkspaceRootOwnershipManager({ lockDirectory });
  const prepareInput = { operationId: 'bind-child-copy', accountServerId: serverId, action: { kind: 'copy_once' as const, contentPolicy },
    sourceMachineId: childRef.machineId, targetMachineId: targetRef.machineId,
    sourceWorkspaceRefId: childRef.id, targetWorkspaceRefId: targetRef.id,
    sourceRootPath: childRef.rootPath, targetRootPath: targetRef.rootPath };
  const probeSource = async () => await rootOwner.tryAcquire({ ownerId: 'source-custody-probe', canonicalRoot: sourcePath, operation: 'handoff' });
  // The real bootstrap may not have created the target yet, or abort may have
  // restored its original absence. Probe its root loan without inventing bytes.
  const probeTarget = async () => await rootOwner.tryAcquire({ ownerId: 'target-custody-probe', canonicalRoot: targetPath,
    operation: 'handoff', deferRootIdentityBinding: true });
  return { child, get parent() { return parent; }, get parentManagedWorkspaceSync() {
    if (!parentManagedWorkspaceSync) throw new Error('The physical source managed Sync runtime is unavailable');
    return parentManagedWorkspaceSync;
  }, prepareInput, targetPath, sourcePath, lockDirectory, probeSource, probeTarget, workerAdmissions, nativeCarrierRuntimes,
    settleProjects: async (machineId?: string) => {
      if (machineId !== undefined) {
        const runtime = daemonRuntimes.get(machineId);
        if (!runtime) throw new Error('The receiving daemon runtime is unavailable');
        await runtime.whenProjectsSettled();
        return;
      }
      await Promise.all([...daemonRuntimes.values()].map(runtime => runtime.whenProjectsSettled()));
    },
    sourceRef, childRef, childInstallationId, targetRef, projection, managedChild, parentRpcHandlers: handlers,
    get targetParent() { return targetParent; },
    openSourceNativeStream: async (endpointId: string) => {
      if (!sourceBrokerClient) throw new Error('Source native process boundary is unavailable');
      return sourceBrokerClient.openStream(endpointId);
    },
    restartSourceParent: async (construct?: Parameters<typeof compose>[1]) => {
      await parent.stop();
      parent = await compose(sourceRef.machineId, construct);
      handlers.clear();
      await registerSeedExport(registrar);
      registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: registrar, service: parent.workspaceSync });
    },
    restartTargetParent: async () => {
      if (!targetParent) throw new Error('Physical target runtime is unavailable');
      await targetParent.stop();
      targetParent = await compose(targetRef.machineId);
      targetParentHandlers.clear();
      registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: { registerHandler(method, handler) {
        targetParentHandlers.set(method, (raw, context) => handler(raw as Parameters<typeof handler>[0], context));
      } }, service: targetParent.workspaceSync });
    },
    targetChild, targetParentRpcHandlers: targetParentHandlers, targetChildRef, targetChildInstallationId, targetProjection, managedTargetChild,
    credentials, targetCredentials, serverId, parentServerId, managedHomeId, controller: managedChild.controller,
    projectRowsFromHttp: options.projectRowsFromHttp === true, registerSeedExport, seedExportFailures, mintAdmittedSeedCarrier,
    // External enrollment/socket/native boundaries now report the replacement
    // gap; existing parent custody is deliberately not modified by this fact.
    retireTargetChild: () => { targetChildRetired = true; delete managedTargetChild.enrolledMachineId; },
    driftNativeRoot: () => { nativeProjection = { ...projection, observation: { ...projection.observation, nativeResourceId: 'container-replaced' } }; },
    driftTargetNativeRoot: () => { nativeTargetProjection = { ...targetProjection,
      observation: { ...targetProjection.observation, nativeResourceId: 'target-container-replaced' } }; } };
  } finally {
    finishInitialization();
  }
}

/** Real installed RPC consumers; only the Home/socket/OS boundaries are emulated. */
export async function composeInstalledBindTargetTransport(
  fixture: Awaited<ReturnType<typeof composeBindChildSourcePhaseTestRuntime>>,
  options: Readonly<{
    operationId: string;
    bootstrapOperationId?: string;
    onCompletedPrepare?: () => Promise<void>;
    isRequesterAccessCurrent?: () => boolean;
    releaseReason?: import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas').WorkspaceSyncTargetBootstrapReleaseV1['reason'];
    originalRoot?: import('@happier-dev/protocol/actions/externalActionApi').ExternalActionExecutionAuthorizationV1;
    sourceRouting?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceRoutingV1;
    sourceExecution?: import('@happier-dev/protocol/socketRpc').WorkspaceSyncSourceExecutionV1;
    installedIdentities?: ReadonlyMap<string, import('@happier-dev/protocol/machines/identity/installationIdentity').MachineInstallationIdentityV1>;
  }>,
) {
  const [api, rpc, authorization, actions, identity, installationStore, crypto, dispatch, socketSchemas] = await Promise.all([
    import('@/api/apiMachine'), import('@/api/rpc/RpcHandlerManager'), import('@/api/machine/machineRpcAuthorization'),
    import('@happier-dev/protocol/actions/externalActionApi'), import('@happier-dev/protocol/machines/identity/installationIdentity'),
    import('@/daemon/identity/store'), import('tweetnacl'), import('@/rpc/handlers/_actionDispatchAdapter'),
    import('@happier-dev/protocol/socketRpc'),
  ]);
  const { API_TOKEN_FULL_GRANT_V1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
  const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
  if (!fixture.targetParent && (!fixture.targetChild || fixture.targetRef.machineId !== fixture.targetChildRef.machineId)) {
    throw new Error('Installed target transport requires the physical target runtime');
  }
  const sourceCustodian = readAccountIdFromToken(fixture.credentials.token);
  const targetCustodian = readAccountIdFromToken(fixture.targetCredentials.token);
  if (!sourceCustodian || !targetCustodian) throw new Error('Installed transport requires both custodian credentials');
  const ids = [...new Set([fixture.sourceRef.machineId, fixture.targetRef.machineId,
    ...(fixture.targetChild ? [fixture.targetChildRef.machineId] : [])])];
  const nativeTargetController = fixture.managedTargetChild.controller;
  if (!nativeTargetController) throw new Error('The native fixture requires its installed controller.');
  const installed = new Map(ids.map(machineId => {
    const existing = options.installedIdentities?.get(machineId);
    if (existing) return [machineId, existing] as const;
    const keys = crypto.default.sign.keyPair();
    const installationId = machineId === fixture.sourceRef.machineId ? fixture.controller.installationId
      : machineId === fixture.targetChildRef.machineId ? fixture.targetChildInstallationId : nativeTargetController.installationId;
    return [machineId, { version: 1 as const, createdAt: 1, installationId,
      publicKey: Buffer.from(keys.publicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') }];
  }));
  const installedAt = (machineId: string) => {
    const result = installed.get(machineId);
    if (!result) throw new Error(`No installed OS identity for ${machineId}`);
    return result;
  };
  const identityBoundary = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync')
    .mockReturnValue(installedAt(fixture.sourceRef.machineId));
  onTestFinished(() => identityBoundary.mockRestore());
  const sourceAdmission = options.sourceRouting?.sourceContext?.machineAdmission ?? { actorAccountId: 'borrower', custodianAccountId: 'owner', machineId: fixture.childRef.machineId,
    installationId: fixture.childInstallationId, role: 'use' as const, encryptionMode: 'plain' as const };
  // The borrower keeps native placement on another custodian's target only with Manage;
  // Can use needs its own member capture first (owner ruling 2026-11-15).
  const targetAdmission = { ...sourceAdmission, custodianAccountId: targetCustodian,
    machineId: fixture.targetChildRef.machineId, installationId: fixture.targetChildInstallationId,
    role: 'manage' as const };
  const sourceRouting = socketSchemas.WorkspaceSyncSourceRoutingV1Schema.parse(options.sourceRouting ?? { v: 1, phase: 'prepare', operationId: options.operationId,
    accountServerId: fixture.serverId, sourceMachineId: sourceAdmission.machineId, sourceRootPath: fixture.childRef.rootPath,
    sourceSessionId: 'actual-source-session', sourceContext: { machineAdmission: sourceAdmission,
      callerAuthority: 'account_automation', callerInputConstraints: { models: null, permissionModes: null }, workspaceWrites: 'allow' } });
  // A genuine Home response vector, not a claim that the issuer minted this Root.
  const root = actions.ExternalActionExecutionAuthorizationV1Schema.parse(options.originalRoot ?? { v: 1, token: 'original-source-root', binding: {
    accountId: 'borrower', principalId: 'borrower', credentialId: 'source-pat', grant: API_TOKEN_FULL_GRANT_V1,
    custodianAccountId: 'owner', serverIdentityId: fixture.serverId, machineId: sourceAdmission.machineId,
    installationId: sourceAdmission.installationId, actionId: 'session.handoff', requestId: options.operationId,
    requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: sourceAdmission.machineId },
    handoffAdmission: { sessionId: sourceRouting.sourceSessionId, sourceMachineId: sourceAdmission.machineId,
      sourceInstallationId: sourceAdmission.installationId, targetMachineId: targetAdmission.machineId,
      targetInstallationId: targetAdmission.installationId },
  } });
  const sourceAdmissionMethod = options.sourceExecution?.method
    ?? `${fixture.sourceRef.machineId}:${RPC_METHODS.DAEMON_WORKSPACE_SYNC_MATERIALIZE_FOR_OPEN}`;
  const observed = { preflightEndpoint: undefined as WorkspaceSyncPhysicalEndpointV1 | undefined,
    prepared: false, releaseDestination: undefined as string | undefined, rootRetired: false,
    sourceAdmissionChecks: 0,
    releaseReasons: [] as string[],
    phaseOutcomes: [] as Array<{ machineId: string; phase: string; result?: unknown; error?: string; errorCode?: string }>,
    rpcDiagnostics: [] as Array<{ machineId: string; message: string; method?: string; outcomeCode?: string; error?: string }> };
  let preparedRequestTargetRefId: string | undefined;
  const homeResponse = async (url: string, raw: unknown) => {
    if (!url.endsWith('/admission/verify')) return undefined;
    if (!raw || typeof raw !== 'object' || !('proof' in raw) || !('context' in raw) || !('method' in raw)) throw new Error('Missing installed Home proof');
    const signerMachineId = new URL(url).pathname.split('/')[3]!;
    if (signerMachineId === fixture.sourceRef.machineId
      && raw.method === sourceAdmissionMethod) {
      observed.sourceAdmissionChecks += 1;
    }
    const signer = installedAt(signerMachineId);
    const accountId = signerMachineId === fixture.sourceRef.machineId ? sourceCustodian : targetCustodian;
    const seed = 'workspaceSyncSeedRouting' in raw ? socketSchemas.WorkspaceSyncSeedRoutingV1Schema.parse(raw.workspaceSyncSeedRouting) : undefined;
    const b = seed?.sourceWriterTarget ?? ('workspaceSyncSourceWriterTargetRouting' in raw
      ? socketSchemas.WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse(raw.workspaceSyncSourceWriterTargetRouting) : undefined);
    const original = 'callerInputAuthorization' in raw ? actions.ExternalActionExecutionAuthorizationV1Schema.parse(raw.callerInputAuthorization) : undefined;
    const signedPhase = b && socketSchemas.isSignedWorkspaceSyncRequesterPhaseV1(b, original);
    if (b?.target.phase === 'release' && !signedPhase && signerMachineId === fixture.sourceRef.machineId) {
      throw new Error('Rootless cleanup has no source key-discovery purpose');
    }
    const target = 'workspaceSyncTargetRouting' in raw ? socketSchemas.WorkspaceSyncTargetRoutingV1Schema.parse(raw.workspaceSyncTargetRouting) : undefined;
    const source = 'workspaceSyncSourceRouting' in raw ? socketSchemas.WorkspaceSyncSourceRoutingV1Schema.parse(raw.workspaceSyncSourceRouting) : undefined;
    if (original) {
      if (observed.rootRetired) throw new Error('The historical borrower Root was retired');
      expect(original).toEqual(root);
    }
    if (b) {
      expect(b.sourceWriter).toEqual(fixture.controller);
      expect(b.source).toEqual(sourceRouting);
      const targetRef = seed ? fixture.targetRef : fixture.targetChildRef;
      expect(b.target).toMatchObject({ operationId: options.operationId, accountServerId: fixture.serverId,
        targetMachineId: targetRef.machineId, targetRootPath: targetRef.rootPath });
    } else expect(source).toEqual(sourceRouting);
    const admission = socketSchemas.SocketRpcMachineAdmissionContextV1Schema.parse(raw.context);
    const sourceExecution = 'workspaceSyncSourceExecution' in raw
      ? socketSchemas.WorkspaceSyncSourceExecutionV1Schema.parse(raw.workspaceSyncSourceExecution) : undefined;
    if (sourceExecution && options.sourceExecution) expect(sourceExecution).toEqual(options.sourceExecution);
    const purpose = { context: admission, method: String(raw.method), ...(original ? { callerInputAuthorization: original } : {}),
      ...(sourceExecution ? { workspaceSyncSourceExecution: sourceExecution } : {}),
      ...(seed ? { workspaceSyncSeedRouting: seed } : b ? { workspaceSyncSourceWriterTargetRouting: b } : {}), ...(source ? { workspaceSyncSourceRouting: source } : {}),
      ...(target ? { workspaceSyncTargetRouting: target } : {}) };
    expect(verifyMachineInstallationProof({ publicKey: readInstallationMlDsa65PublicKey(signer),
      proof: identity.MachineInstallationProofV1Schema.parse(raw.proof), payload: { version: 1,
        machineId: signerMachineId, installationId: signer.installationId, accountId, rpcAdmission: purpose } })).toBe(true);
    if (b?.target.phase === 'release' && original && options.isRequesterAccessCurrent?.() === false) {
      return { status: 403, data: { v: 1, ok: false } };
    }
    const destinationMachineId = String(raw.method).slice(0, String(raw.method).indexOf(':'));
    const destination = installedAt(destinationMachineId);
    const { installationMlDsa65PublicKey: _publicKey, ...destinationRecipient } = installationKeysAnswerFixture(destination, destination.installationId);
    return { status: 200, data: { v: 1, ok: true, ...(b && (b.target.phase !== 'release' || signedPhase) ? { destinationInstallation: {
      machineId: destinationMachineId, installationId: destination.installationId, installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(destination) },
      destinationRecipient } : {}) } };
  };
  const managers = new Map(ids.map(machineId => {
    const own = installedAt(machineId);
    const accountId = machineId === fixture.sourceRef.machineId ? sourceCustodian : targetCustodian;
    const credentials = machineId === fixture.sourceRef.machineId ? fixture.credentials : fixture.targetCredentials;
    const manager = new rpc.RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: (message, fields) => {
      // Observe the real ingress decision without intercepting handlers or
      // decrypting replies through an alternate cipher. Never record carriers.
      const record = fields && typeof fields === 'object' ? fields : {};
      const error = 'error' in record ? record.error : undefined;
      observed.rpcDiagnostics.push({ machineId, message,
        ...('method' in record && typeof record.method === 'string' ? { method: record.method } : {}),
        ...('outcomeCode' in record && typeof record.outcomeCode === 'string' ? { outcomeCode: record.outcomeCode } : {}),
        ...(error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
          ? { error: error.message } : {}) });
    },
      authorizeRequest: request => authorization.authorizeMachineRpcRequest(request, { machineId,
        resolveCustodianAccountId: async () => accountId, resolveInstallationId: () => own.installationId,
        resolveHomeServerIdentityId: async () => fixture.serverId,
        readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
        verifyMachineAdmission: admitted => authorization.verifyMachineRpcAdmissionCurrent({ ...admitted,
          ...(admitted.workspaceSyncSeedRouting ? { workspaceSyncSeedReceiver: { machineId, installationId: own.installationId, accountId } }
            : admitted.workspaceSyncTargetRouting ? { workspaceSyncTargetReceiver: { machineId, installationId: own.installationId } }
            : { workspaceSyncSourceWriterTargetReceiver: { machineId, installationId: own.installationId, accountId } }),
          privateKey: own.privateKey, daemonToken: credentials.token, serverHttpBaseUrl: 'https://bind-child-home.invalid' }) }) });
    registerMachineWorkspaceSyncRpcHandlers({ rpcHandlerManager: manager, service: machineId === fixture.sourceRef.machineId
      ? fixture.parent.workspaceSync : machineId === fixture.targetChildRef.machineId ? fixture.targetChild!.workspaceSync : fixture.targetParent!.workspaceSync });
    return [machineId, manager];
  }));
  const sourceManager = managers.get(fixture.sourceRef.machineId);
  if (!sourceManager) throw new Error('The installed source receiver is unavailable');
  await fixture.registerSeedExport(sourceManager);
  const clients = new Map(ids.map(machineId => {
    const credentials = machineId === fixture.sourceRef.machineId ? fixture.credentials : fixture.targetCredentials;
    const client = runWithServerHttpBaseUrl('https://bind-child-home.invalid', () =>
      new api.ApiMachineClient(credentials.token, { id: machineId, encryptionMode: 'plain',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 }));
    Reflect.set(client, 'socket', createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, raw) => {
      if (!raw || typeof raw !== 'object' || !('method' in raw) || typeof raw.method !== 'string'
        || !('params' in raw)
        || !('workspaceSyncSourceWriterTargetRouting' in raw) && !('workspaceSyncSeedRouting' in raw)) throw new Error('Missing installed TARGET carrier');
      const seed = 'workspaceSyncSeedRouting' in raw ? socketSchemas.WorkspaceSyncSeedRoutingV1Schema.parse(raw.workspaceSyncSeedRouting) : undefined;
      const b = seed?.sourceWriterTarget ?? socketSchemas.WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse('workspaceSyncSourceWriterTargetRouting' in raw ? raw.workspaceSyncSourceWriterTargetRouting : undefined);
      const release = b.target.phase === 'release';
      const signedPhase = !release || socketSchemas.isSignedWorkspaceSyncRequesterPhaseV1(b, root);
      if (signedPhase) {
        if (!('requestId' in raw) || typeof raw.requestId !== 'string') throw new Error('Signed TARGET carrier lacks its request identity');
        if (!('externalActionExecution' in raw)) throw new Error('Effectful target transport did not sign its original Root');
        const signed = actions.ExternalActionMachineRpcExecutionV1Schema.parse(raw.externalActionExecution);
        const { verifyExternalActionMachineRpcRequestV1 } = await import('@happier-dev/protocol/actions/externalActionMachineSignature');
        expect(signed).toMatchObject({ authorization: root, installationId: installedAt(machineId).installationId });
        expect(verifyExternalActionMachineRpcRequestV1({ authorizationToken: root.token, effectActionId: signed.effectActionId,
          target: signed.target, installationId: signed.installationId, event: socketSchemas.SOCKET_RPC_EVENTS.CALL,
          method: raw.method, requestId: raw.requestId, params: raw.params, requesterAccountContext: signed.authorization.requesterAccountContext,
          ...(seed ? { workspaceSyncSeedRouting: seed } : { workspaceSyncSourceWriterTargetRouting: b }),
          publicKey: new Uint8Array(Buffer.from(readInstallationMlDsa65PublicKey(installedAt(machineId)), 'base64url')),
          signature: signed.machineSignature })).toBe(true);
      } else expect(raw).not.toHaveProperty('externalActionExecution');
      const destinationMachineId = raw.method.slice(0, raw.method.indexOf(':'));
      const receiver = managers.get(destinationMachineId);
      if (!receiver) throw new Error('Target transport selected an unknown installed recipient');
      if (observed.rootRetired && (destinationMachineId !== fixture.targetRef.machineId || b.target.phase !== 'release')) {
        throw new Error('Cleanup contacted retired chosen target authority');
      }
      // Home keeps the temporary carrier key for its own grant; the receiver gets the signed route without it.
      const deliveredSeed = seed && (({ carrierPublicKey: _carrierPublicKey, ...delivered }) => delivered)(seed);
      const admission = seed ? sourceRouting.sourceContext!.machineAdmission : !signedPhase ? { actorAccountId: sourceCustodian, custodianAccountId: sourceCustodian, machineId: fixture.sourceRef.machineId,
        installationId: fixture.controller.installationId, role: 'manage' as const, encryptionMode: 'plain' as const } : targetAdmission;
      const incoming = { ...raw, method: raw.method, params: raw.params,
        workspaceSyncSeedRouting: deliveredSeed, workspaceSyncSourceWriterTargetRouting: seed ? undefined : b,
        machineAdmission: admission, callerAuthority: signedPhase ? sourceRouting.sourceContext!.callerAuthority : 'present_user' as const,
        ...(signedPhase ? { callerInputAuthorization: root, callerInputConstraints: sourceRouting.sourceContext!.callerInputConstraints,
          sessionActionOrigin: sourceRouting.sourceContext!.sessionActionOrigin } : {}) };
      identityBoundary.mockReturnValue(installedAt(destinationMachineId));
      try {
        // The seed runs inside the active SOURCE operation. Refreshing and settling
        // SOURCE Project rows in this transport would wait on the operation itself.
        if (fixture.projectRowsFromHttp && !seed) {
          // These installed recipients are separate daemon processes in the
          // product. Scope this in-process network fixture through the real
          // owner's HTTP reader, never by adding TARGET rows to P1's graph.
          await runWithServerHttpBaseUrl('https://bind-child-home.invalid', () => readProjectAccountRows({
            credentials: destinationMachineId === fixture.sourceRef.machineId ? fixture.credentials : fixture.targetCredentials,
            serverId: fixture.serverId, publication: 'installed',
          }));
          await fixture.settleProjects(destinationMachineId);
        }
        const result = await receiver.handleRequest(incoming);
        if (release) observed.releaseDestination = destinationMachineId;
        if (machineId === fixture.sourceRef.machineId && b.target.phase === 'prepare' && options.onCompletedPrepare) {
          expect(typeof result).toBe('string');
          expect(await fixture.probeTarget()).toMatchObject({ kind: 'overlap' });
          observed.prepared = true;
          identityBoundary.mockReturnValue(installedAt(machineId));
          await options.onCompletedPrepare();
        }
        return { ok: true, result,
          ...(seed?.carrierPublicKey ? { workspaceSyncSeedCarrier: fixture.mintAdmittedSeedCarrier(seed.carrierPublicKey) } : {}) };
      } finally {
        identityBoundary.mockReturnValue(installedAt(machineId));
        if (fixture.projectRowsFromHttp && !seed) {
          await runWithServerHttpBaseUrl('https://bind-child-home.invalid', () => readProjectAccountRows({
            credentials, serverId: fixture.serverId, publication: 'installed',
          }));
          await fixture.settleProjects(destinationMachineId);
        }
      }
    } }));
    return [machineId, client];
  }));
  const call = async (descriptor: import('@/workspaces/sync/workspaceSyncTargetAuthority').WorkspaceSyncTargetPhaseDescriptor, context: RpcHandlerContext) => {
    if (descriptor.routing.phase === 'prepare') {
      const { WorkspaceSyncTargetBootstrapPrepareV1Schema } = await import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas');
      const request = WorkspaceSyncTargetBootstrapPrepareV1Schema.parse(descriptor.request);
      expect(request.bootstrapOperationId).toBe(options.bootstrapOperationId ?? options.operationId);
      if (preparedRequestTargetRefId) expect(request.targetWorkspaceRefId).toBe(preparedRequestTargetRefId);
      preparedRequestTargetRefId = request.targetWorkspaceRefId;
    }
    if (descriptor.routing.phase === 'release') {
      const { WorkspaceSyncTargetBootstrapReleaseV1Schema } = await import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas');
      const request = WorkspaceSyncTargetBootstrapReleaseV1Schema.parse(descriptor.request);
      expect(request).toMatchObject({
        // Project preflight can qualify P2's existing row before prepare. The
        // cleanup locator must retain the exact request definition, whether it
        // originally named logical D or that already-qualified physical row.
        bootstrapOperationId: options.bootstrapOperationId ?? options.operationId,
        targetWorkspaceRefId: preparedRequestTargetRefId ?? fixture.targetChildRef.id });
      // A failed preparation must reach abort cleanup rather than be masked by
      // the successful-copy fixture's expected commit reason. Success assertions
      // below the public materialization result still require committed cleanup.
      if (request.reason !== 'abort') expect(request.reason).toBe(options.releaseReason ?? 'abort');
      observed.releaseReasons.push(request.reason);
      expect(descriptor.machineId).toBe(fixture.targetRef.machineId);
      expect(descriptor.signal?.aborted).not.toBe(true);
      if (descriptor.physicalEndpoint && !socketSchemas.isSignedWorkspaceSyncRequesterPhaseV1(descriptor.routing, root)) {
        expect(context.callerInputAuthorization).toBeUndefined();
        expect(context.workspaceSyncTargetRouting).toBeUndefined();
      }
    }
    const machineId = context.machineAdmission?.machineId === fixture.targetChildRef.machineId
      ? fixture.targetChildRef.machineId : fixture.sourceRef.machineId;
    const client = clients.get(machineId)!;
    identityBoundary.mockReturnValue(installedAt(machineId));
    let result: unknown;
    try {
      result = await client.callWorkspaceSyncTargetPhase({ ...descriptor,
        credentials: machineId === fixture.sourceRef.machineId ? fixture.credentials : fixture.targetCredentials,
        context: dispatch.buildActionExecutorContextForRpc({ ...context, serverId: fixture.serverId }) });
      // Observe only the canonical caller's decoded result. Do not decrypt the
      // network acknowledgement through a second codec or record authority bytes.
      observed.phaseOutcomes.push({ machineId, phase: descriptor.routing.phase, result });
    } catch (error) {
      observed.phaseOutcomes.push({ machineId, phase: descriptor.routing.phase,
        ...(error instanceof Error ? { error: error.message } : {}),
        ...(error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? { errorCode: error.code } : {}) });
      if (error instanceof Error) error.message += `; installed RPC diagnostics: ${JSON.stringify(observed.rpcDiagnostics)}`;
      throw error;
    }
    if (machineId === fixture.sourceRef.machineId && descriptor.routing.phase === 'preflight') {
      if (!result || typeof result !== 'object' || !('physicalEndpoint' in result)) throw new Error('The installed preflight did not return its verified recipient');
      observed.preflightEndpoint = WorkspaceSyncPhysicalEndpointV1Schema.parse(result.physicalEndpoint);
    }
    return result;
  };
  const sourceContext: RpcHandlerContext = { signal: new AbortController().signal,
    machineAdmission: sourceAdmission, callerAuthority: sourceRouting.sourceContext!.callerAuthority, callerInputAuthorization: root,
    callerInputConstraints: sourceRouting.sourceContext!.callerInputConstraints, workspaceSyncSourceRouting: sourceRouting,
    ...(options.sourceExecution ? { workspaceSyncSourceExecution: options.sourceExecution } : {}),
    verifyMachineAdmissionCurrent: async () => authorization.verifyMachineRpcAdmissionCurrent({ context: sourceAdmission,
      method: sourceAdmissionMethod,
      workspaceSyncSourceRouting: sourceRouting, callerInputAuthorization: root, workspaceSyncSourceReceiver: fixture.controller,
      ...(options.sourceExecution ? { workspaceSyncSourceExecution: options.sourceExecution } : {}),
      privateKey: installedAt(fixture.sourceRef.machineId).privateKey, daemonToken: fixture.credentials.token,
      serverHttpBaseUrl: 'https://bind-child-home.invalid' }) };
  return { call, callSeed: async (descriptor: Parameters<CallWorkspaceSyncSeedExport>[0], context: RpcHandlerContext) => {
      const machineId = fixture.targetRef.machineId;
      const client = clients.get(machineId);
      if (!client) throw new Error('The installed physical target seed sender is unavailable');
      identityBoundary.mockReturnValue(installedAt(machineId));
      let result: unknown;
      try {
        result = await client.callWorkspaceSyncSeedExport({ ...descriptor, credentials: fixture.targetCredentials,
          context: dispatch.buildActionExecutorContextForRpc({ ...context, serverId: fixture.serverId }) });
      } catch (error) {
        observed.phaseOutcomes.push({ machineId, phase: 'seed',
          ...(error instanceof Error ? { error: error.message } : {}),
          ...(error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? { errorCode: error.code } : {}) });
        throw error;
      }
      // Keep finite phase diagnostics without recording transfer authorization
      // tokens, the original Root, or encrypted request/reply material.
      observed.phaseOutcomes.push({ machineId, phase: 'seed', ...(result && typeof result === 'object' ? {
        result: {
          ...('success' in result && typeof result.success === 'boolean' ? { success: result.success } : {}),
          ...('error' in result && typeof result.error === 'string' ? { error: result.error } : {}),
          ...('code' in result && typeof result.code === 'string' ? { code: result.code } : {}),
        },
      } : {}) });
      return result;
    }, homeResponse, sourceContext, sourceRouting, observed,
    withInstalledMachine: async <T>(machineId: string, run: () => Promise<T>): Promise<T> => {
      const previous = installationStore.readInstallationIdentityIfExistsSync();
      identityBoundary.mockReturnValue(installedAt(machineId));
      try { return await run(); } finally { identityBoundary.mockReturnValue(previous); }
    }, retire: () => {
    observed.rootRetired = true; fixture.retireTargetChild();
    Reflect.set(clients.get(fixture.targetChildRef.machineId)!, 'socket', createApiSessionSocketStub({ connected: false }));
  } };
}
