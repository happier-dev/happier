import axios from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { Machine } from '@/api/types';
import { configuration } from '@/configuration';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createDeferred } from '@/testkit/async/deferred';
import {
  createAccountEncryptionCurrentnessFixture,
  createSessionListResponseFixture,
} from '@/testkit/backends/sessionFixtures';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from './bootstrapMachineSyncRuntime';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('#67b: bootstrapMachineSyncRuntime requester recovery concurrency', () => {
  it('does not block requester usage-limit restore or session activation behind slow per-session reply recovery', async () => {
    const root = await mkdtemp(join(tmpdir(), 'p67b-requester-recovery-'));
    const machineId = 'machine-p67b-bootstrap';
    const requesterSessionId = 'c123456789012345678901234';
    const accountId = 'owner-account';
    const credentials = {
      token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
      encryption: null,
    };

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (url.includes('/v1/account/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      }
      if (url.includes('/v2/sessions')) {
        return { status: 200, data: createSessionListResponseFixture([]) };
      }
      return { status: 200, data: {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url) => {
      if (url.includes('/v2/follows/pending-receivers')) {
        return { status: 200, data: { ok: true, v: 1, sessionIds: [] } };
      }
      return { status: 200, data: {} };
    });

    const replyEntered = createDeferred<void>();
    const replyRelease = createDeferred<void>();
    const activationEntered = createDeferred<void>();
    let usageLimitRestoredWhileReplyBlocked = false;
    let activationEnteredWhileReplyBlocked = false;
    let replyReleased = false;

    let onConnect: (() => void | Promise<void>) | undefined;
    const apiMachine = {
      ...createApiMachineTransportFixture(),
      connect: (options: { onConnect?: () => void | Promise<void> }) => {
        onConnect = options.onConnect;
      },
      setRPCHandlers: () => ({
        restoreSessionAccountUsageLimitRecovery: async (sessionId: string) => {
          if (sessionId === requesterSessionId && !replyReleased) {
            usageLimitRestoredWhileReplyBlocked = true;
          }
        },
      }),
      registerLiveStreamRelayRoutes: () => {},
      listPendingRequesterSessionBootstraps: async () => [],
      waitForStartupAgentIsolation: async () => true,
      updateDaemonState: async () => 'published' as const,
      updateMachineMetadata: async () => 'published' as const,
      requestSessionMessageReplyRecoveryForSession: async (sessionId: string) => {
        if (sessionId === requesterSessionId) {
          replyEntered.resolve();
          await replyRelease.promise;
        }
      },
      emitExternalSessionTranscriptUpdate: () => {},
      sendMachineTransferEnvelope: () => {},
      sendMachineLiveStreamRelayEnvelope: () => {},
      getPeerMediationMachineRpcHandlerManager: () => ({ invokeLocal: async () => ({ ok: true }) }),
    } as unknown as ApiMachineClient;

    const machine: Machine = {
      id: machineId,
      encryptionMode: 'plain',
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
    };

    let bootstrap: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
    let connected: Promise<void> | undefined;
    try {
      bootstrap = await bootstrapMachineSyncRuntime({
        cliVersion: 'test',
        machineId,
        machine,
        credentials,
        preferredHost: 'host.local',
        happyHomeDir: root,
        happyLibDir: root,
        filesystemAccessPolicy: { kind: 'osUser' },
        takeoverRequested: false,
        isShuttingDown: () => false,
        createConnectedApiMachine: () => apiMachine,
        attachTransferRuntimeStatePublisher: async () => {},
        startAutomationWorkerForMachine: () => null,
        startMemoryWorkerForMachine: async () => null,
        startVoiceInferenceWorkerForMachine: async () => null,
        spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
        spawnSessionForInternalResume: async () => ({ type: 'success', sessionId: 'unused' }),
        stopSession: async () => ({ status: 'stopped' }),
        isSessionAlreadyRunning: async () => false,
        resolveCurrentMachineExecutionOriginContext: async () => ({
          serverIdentityId: 'home-p67b',
          machineId,
        }),
        readRequesterSessionCredentialBindings: async () => ({
          status: 'ready',
          bindings: [
            {
              sessionId: requesterSessionId,
              attribution: {
                serverId: configuration.activeServerId,
                accountId,
                machineId,
                installationId: 'installation-p67b',
              },
            },
          ],
        }),
        resolveRequesterSessionRuntimeContext: async (sessionId) => {
          if (sessionId === requesterSessionId && !replyReleased) {
            activationEnteredWhileReplyBlocked = true;
            activationEntered.resolve();
          }
          return null;
        },
        releaseRequesterSessionRuntimeContext: async () => {},
        loadLocalSessionMetadataForHandoff: async () => null,
        beforeShutdown: async () => {},
        requestShutdown: () => {},
        directPeerServerLifecycle: null,
        directTransferRegistryHost: createCliRegistryHostV1(),
        connectedServiceRefreshLoopHandle: null,
        connectedServiceQuotasLoopHandle: null,
        daemonServerWorkScheduler: {} as never,
      });

      if (!onConnect) throw new Error('Expected onConnect callback');
      connected = Promise.resolve(onConnect());
      await replyEntered.promise;

      const raced = await Promise.race([
        activationEntered.promise.then(() => 'unblocked' as const),
        pause(200).then(() => 'stalled' as const),
      ]);

      replyReleased = true;
      replyRelease.resolve();
      await connected;

      expect(raced).toBe('unblocked');
      expect(usageLimitRestoredWhileReplyBlocked).toBe(true);
      expect(activationEnteredWhileReplyBlocked).toBe(true);
    } finally {
      replyReleased = true;
      replyRelease.resolve();
      await connected;
      if (bootstrap) await retireMachineSyncRuntimeAttempt(bootstrap);
      await rm(root, { recursive: true, force: true });
    }
  });
});
