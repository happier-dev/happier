import axios from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TimedPendingResetStartV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { configuration, reloadConfiguration } from '@/configuration';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createAccountEncryptionCurrentnessFixture, createSessionListResponseFixture } from '@/testkit/backends/sessionFixtures';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt, type BootstrapMachineSyncRuntimeParams } from './bootstrapMachineSyncRuntime';

type MachineClient = NonNullable<Awaited<ReturnType<BootstrapMachineSyncRuntimeParams['createConnectedApiMachine']>>>;

const previousHome = process.env.HAPPIER_HOME_DIR;
let root: string;
let retire: (() => Promise<void>) | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'happier-timed-reset-'));
  process.env.HAPPIER_HOME_DIR = root;
  reloadConfiguration();
  vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
    data: url.includes('/v1/account/encryption/currentness') ? createAccountEncryptionCurrentnessFixture({ mode: 'plain' })
      : url.includes('/v2/pending/reset-starts/receivers') ? { sessionIds: [] }
      : url.includes('/v2/sessions') ? createSessionListResponseFixture([]) : {} }));
  vi.spyOn(axios, 'post').mockImplementation(async url => ({ status: 200,
    data: url.includes('/v2/follows/pending-receivers') ? { ok: true, v: 1, sessionIds: [] } : {} }));
});

afterEach(async () => {
  await retire?.();
  retire = undefined;
  vi.restoreAllMocks();
  if (previousHome === undefined) delete process.env.HAPPIER_HOME_DIR; else process.env.HAPPIER_HOME_DIR = previousHome;
  reloadConfiguration();
  await rm(root, { recursive: true, force: true });
});

/** A freshly started computer. The Home's socket is the replaced boundary. */
async function computer(home: Readonly<{ held: () => TimedPendingResetStartV1[]; released: unknown[] }>) {
  let onConnect: (() => void | Promise<void>) | undefined;
  const signInsAsked: string[] = [];
  const transport = {
    ...createApiMachineTransportFixture(),
    connect: (input: { onConnect?: () => void | Promise<void> }) => { onConnect = input.onConnect; },
    setRPCHandlers: () => ({ restoreSessionAccountUsageLimitRecovery: async () => {} }),
    registerLiveStreamRelayRoutes: () => {},
    listPendingRequesterSessionBootstraps: async () => [],
    listWaitingGuestStarts: async () => [],
    readTimedPendingResetStarts: async (sessionId?: string) => home.held().filter(hold => !sessionId || hold.sessionId === sessionId),
    releasePendingResetStart: async (request: unknown) => { home.released.push(request); },
    onPendingSessionActivationHint: () => () => {},
    waitForStartupAgentIsolation: async () => true,
    updateDaemonState: async () => 'published' as const,
    updateMachineMetadata: async () => 'published' as const,
    requestSessionMessageReplyRecoveryForSession: async () => {},
    emitExternalSessionTranscriptUpdate: () => {}, sendMachineTransferEnvelope: () => {},
    sendMachineLiveStreamRelayEnvelope: () => {},
    getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
  };
  const runtime = await bootstrapMachineSyncRuntime({
    cliVersion: 'test', machineId: 'machine',
    machine: { id: 'machine', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
    credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`, encryption: null },
    preferredHost: 'host.local', happyHomeDir: root, happyLibDir: root, filesystemAccessPolicy: { kind: 'osUser' },
    takeoverRequested: false, isShuttingDown: () => false,
    createConnectedApiMachine: () => transport as unknown as MachineClient,
    attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
    startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
    spawnSession: async () => { throw new Error('Nothing may start'); },
    spawnSessionForInternalResume: async () => ({ type: 'error', errorCode: 'UNEXPECTED', errorMessage: 'not here' }),
    stopSession: async () => ({ status: 'stopped' }), isSessionAlreadyRunning: async () => false,
    requesterServerId: configuration.activeServerId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: 'machine' }),
    readRequesterSessionCredentialBindings: async () => ({ status: 'ready', bindings: [] }),
    resolveRequesterSessionRuntimeContext: async sessionId => { signInsAsked.push(sessionId); return null; },
    releaseRequesterSessionRuntimeContext: async () => {},
    loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown: () => {},
    directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
    connectedServiceRefreshLoopHandle: null,
    connectedServiceQuotasLoopHandle: { stop: async () => {}, pause: () => {}, resume: () => {}, wake: () => {}, subscribeAfterTick: () => () => {} },
    daemonServerWorkScheduler: {} as never,
  });
  retire = () => retireMachineSyncRuntimeAttempt(runtime);
  return { signInsAsked, reconnect: async () => { await onConnect!(); } };
}

it('after a restart, sends another person’s held message at its time without their sign-in', async () => {
  const released: unknown[] = [];
  const hold = { sessionId: 'c123456789012345678901234', localId: 'waiting', resetAtMs: Date.now() + 1_500 };
  const f = await computer({ held: () => [hold], released });
  await f.reconnect();
  if (Date.now() < hold.resetAtMs) expect(released).toEqual([]);
  await vi.waitFor(() => expect(released).toEqual([hold]), { timeout: 5_000 });
  expect(Date.now()).toBeGreaterThanOrEqual(hold.resetAtMs);
  expect(f.signInsAsked).toEqual([]);
});

it('drops a held message the Home no longer names after a reconnect', async () => {
  const released: unknown[] = [];
  const hold = { sessionId: 'c123456789012345678901234', localId: 'waiting', resetAtMs: Date.now() + 2_000 };
  let held = [hold];
  const f = await computer({ held: () => held, released });
  await f.reconnect();
  // Cancelled, or the person lost access, while the computer was away.
  held = [];
  await f.reconnect();
  await new Promise(resolve => setTimeout(resolve, Math.max(0, hold.resetAtMs - Date.now()) + 300));
  expect(released).toEqual([]);
});
