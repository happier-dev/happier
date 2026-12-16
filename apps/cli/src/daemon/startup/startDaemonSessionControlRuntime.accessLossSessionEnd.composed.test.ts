import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MACHINE_ACCESS_LOSS_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { readProcessIdentityByPid } from '../processIdentity';
import { hashProcessCommand, writeSessionMarker } from '../sessionRegistry';
import type { TrackedSession } from '../types';
import { readOrCreateInstallationIdentity } from '../identity/store';
import { registerSessionLifecycleRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { MACHINE_SESSION_STOP_RPC_SCOPES } from '@/rpc/handlers/actionSpecRpcRegistration';
import { createMachineSessionStopLifecycleActionExecutor } from '@/session/actions/sessionLifecycleActions';
import { readTrackedSessionRequester } from '../sessionEncryption/requesterSessionAccountContextCustody';
import type { RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { registerMachineAccessLossReceiver } from '../externalActions/registerMachineAccessLossReceiver';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';
import {
  legacyPidSessionTrackingKey,
  type SessionTrackingKey,
} from '@/daemon/sessions/sessionTrackingKey';

afterEach(() => vi.restoreAllMocks());

const idle: SessionInputLiveWork = {
  session: 'settled',
  input: 'settled',
  agents: 'settled',
  attention: 'settled',
  settledAt: 1,
};
const working: SessionInputLiveWork = {
  ...idle,
  session: 'active',
  input: 'active',
};

/**
 * The installed daemon's own composition: the receiver options this runtime publishes,
 * its live-work producer fed by the runner's control push, and its ordinary Stop. Home
 * HTTP and the runner process are the boundaries. Once a grant is withdrawn the Home
 * no longer lends the guest's requester authority, so its resolver answers null.
 */
it.each([
  { turn: 'idle', encryptionMode: 'plain' },
  { turn: 'running', encryptionMode: 'plain' },
  // The turn never settles by itself (it waits for an answer): the guest ends it with Stop.
  { turn: 'stopped', encryptionMode: 'plain' },
  { turn: 'stopped', encryptionMode: 'e2ee' },
  // This Machine never held the guest's sign-in: the start their Home signed names them.
  { turn: 'idle', encryptionMode: 'plain', scoped: true },
  { turn: 'stopped', encryptionMode: 'e2ee', scoped: true },
] as const)(
  'ends a withdrawn guest Session ($turn, $encryptionMode Machine, scoped $scoped) without the guest authority the withdrawal removed',
  async ({ turn, encryptionMode, scoped = false }: Readonly<{
    turn: 'idle' | 'running' | 'stopped'; encryptionMode: 'plain' | 'e2ee'; scoped?: boolean }>) => {
    await withConfiguredDaemonTestHome(
      { prefix: 'access-loss-session-end-' },
      async ({ homeDir }) => {
        const sessions = new Map<SessionTrackingKey, TrackedSession>();
        const credentials = {
          token: 'fixture-owner',
          encryption: null,
        } satisfies StoredCredentials;
        const custody = createDaemonSessionMutationCustody({ credentials });
        const installation = await readOrCreateInstallationIdentity();
        const sessionId = 'guest-session';
        let raw: ReturnType<typeof createSessionRecordFixture> | undefined;
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
          const path = new URL(String(url)).pathname;
          if (path.includes('/v2/sessions/') && raw)
            return { status: 200, data: { session: raw } };
          if (path.endsWith('/encryption/currentness'))
            return {
              status: 200,
              data: {
                mode: 'plain',
                version: 1,
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
                updatedAt: 1,
              },
            };
          throw new Error(`Unexpected Home read ${path}`);
        });
        vi.spyOn(axios, 'patch').mockImplementation(async () => {
          throw new Error('Unexpected Home write');
        });
        let receiverOptions:
          | Parameters<
              NonNullable<
                Parameters<
                  typeof startDaemonSessionControlRuntime
                >[0]['onMachineAccessLossReceiverReady']
              >
            >[0]
          | undefined;
        const runtime = await startDaemonSessionControlRuntime({
          machineId: 'machine',
          serverId: configuration.activeServerId,
          serverBaseUrl: configuration.apiServerUrl,
          externalActionAccountId: 'owner',
          credentials,
          api: {} as never,
          daemonSessionMutationCustody: custody,
          connectedServicesMaterializationBaseDir: join(
            homeDir,
            'connected-services',
          ),
          getConnectedServiceRefreshCoordinator: () => null,
          getConnectedServiceQuotasCoordinator: () => null,
          trackedSessionsByKey: sessions,
          spawnAwaiterByKey: new Map(),
          spawnResultResolverByKey: new Map(),
          spawnWebhookTimeoutByKey: new Map(),
          getApiMachineForSessions: () => null,
          spawnResourceCleanupByKey: new Map(),
          sessionAttachCleanupByKey: new Map(),
          connectedServicesRestartRequestedSessions: new Set(),
          startupTerminalRecovery: {
            disconnectedTerminalHostCandidates: [],
            unresolvedTerminalHostSessionIds: [],
          },
          beforeShutdown: async () => {},
          onHappySessionWebhook: async () => {},
          requestShutdown: () => {},
          resolveRequesterSessionRuntimeContext: async () => null,
          releaseRequesterSessionRuntimeContext: async (context) => {
            await context.dispose();
          },
          onMachineAccessLossReceiverReady: (options) => {
            receiverOptions = options;
          },
          processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0' },
        });
        const rpc = new RpcHandlerManager({
          scopePrefix: 'machine',
          localMachineId: 'machine',
          ...(encryptionMode === 'e2ee'
            ? { encryptionMode, encryptionKey: new Uint8Array(32).fill(5), encryptionVariant: 'dataKey' as const }
            : { encryptionMode }),
          logger: () => {},
          authorizeRequest: (request) =>
            authorizeMachineRpcRequest(request, {
              machineId: 'machine',
              resolveCustodianAccountId: async () => 'owner',
              resolveInstallationId: () => installation.installationId,
              verifyMachineAdmission: async () => true,
            }),
        });
        if (!receiverOptions)
          throw new Error('Runtime did not publish its access-loss receiver');
        registerMachineAccessLossReceiver(rpc, {
          ...receiverOptions,
          machineId: 'machine',
        });
        // Only what Stop reads of a person's saved sign-in on this Machine.
        let savedSignIn: RequesterSessionRuntimeContext | null = null;
        registerSessionLifecycleRpcHandlers({
          rpcHandlerManager: rpc,
          actionExecutor: createMachineSessionStopLifecycleActionExecutor({
            stopSession: runtime.stopSession,
          }),
          scopes: MACHINE_SESSION_STOP_RPC_SCOPES,
          requesterSessionRuntime: {
            serverId: configuration.activeServerId,
            resolve: async () => savedSignIn,
            release: async (context) => {
              await context.dispose();
            },
            readSessionRequester: (id) =>
              readTrackedSessionRequester(sessions.values(), id, configuration.activeServerId),
          },
        });
        const stopAs = async (actorAccountId: string, saidMode: 'plain' | 'e2ee' = encryptionMode) =>
          await rpc.handleRequest({
            method: `machine:${RPC_METHODS.STOP_SESSION}`,
            authorization: { kind: 'session.write', sessionId },
            params: { sessionId },
            machineAdmission: {
              actorAccountId,
              custodianAccountId: 'owner',
              role: 'use',
              machineId: 'machine',
              installationId: installation.installationId,
              encryptionMode: saidMode,
            },
          });
        const child = spawn(
          process.execPath,
          ['-e', "process.send('ready'); setInterval(() => {}, 1000)"],
          { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
        );
        const exited = once(child, 'exit');
        let revision = 0;
        const push = async (activity: SessionInputLiveWork) => {
          const response = await fetch(
            `http://127.0.0.1:${runtime.controlPort}/session-activity-changed`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-happier-daemon-token': runtime.controlToken,
              },
              body: JSON.stringify({
                sessionId,
                liveWork: {
                  runnerPid: child.pid,
                  revision: ++revision,
                  activity,
                },
              }),
            },
          );
          expect(response.status).toBe(200);
        };
        try {
          await once(child, 'message');
          const pid = child.pid!;
          const identity = await readProcessIdentityByPid(pid);
          if (!identity) throw new Error('Missing process fixture identity');
          raw = createSessionRecordFixture({
            id: sessionId,
            encryptionMode: 'plain',
            metadataLayoutVersion: 0,
            metadataVersion: 1,
            metadata: JSON.stringify({ machineId: 'machine', path: homeDir }),
          });
          const requester = {
            accountId: 'guest',
            serverId: configuration.activeServerId,
            machineId: 'machine',
            installationId: installation.installationId,
          };
          const tracked: TrackedSession = {
            trackingKey: legacyPidSessionTrackingKey(pid),
            pid,
            childProcess: child,
            happySessionId: sessionId,
            startedBy: 'daemon',
            processStartTimeMs: identity.processStartTimeMs,
            processCommandHash: hashProcessCommand(identity.command),
            ...(scoped ? { scopedSessionRequester: { homeServerIdentityId: 'home-identity',
              attribution: { ...requester, serverId: 'home-identity' } } } : { requesterWorkAttributionV1: requester }),
            spawnOptions: { directory: homeDir },
          };
          sessions.set(tracked.trackingKey, tracked);
          await writeSessionMarker({
            trackingKey: tracked.trackingKey,
            pid,
            happySessionId: sessionId,
            startedBy: 'daemon',
            processStartTimeMs: identity.processStartTimeMs,
            processCommandHash: hashProcessCommand(identity.command),
          });
          await push(turn === 'idle' ? idle : working);
          if (turn === 'stopped') {
            // No record of who started it: nothing proves this Stop, whoever asks.
            sessions.set(tracked.trackingKey, { ...tracked, requesterWorkAttributionV1: undefined, scopedSessionRequester: undefined });
            expect(await stopAs('guest')).not.toMatchObject({ status: 'stopped' });
            if (encryptionMode === 'e2ee') {
              // Nor does a saved sign-in, whatever the Home says about this Machine's encryption.
              savedSignIn = {
                bootstrap: {
                  attribution: requester,
                  serverHttpBaseUrl: configuration.apiServerUrl,
                  getBoundSessionId: () => sessionId,
                  isCurrent: async () => true,
                },
                dispose: async () => {},
              } as unknown as RequesterSessionRuntimeContext;
              for (const saidMode of ['plain', 'e2ee'] as const) {
                expect(await stopAs('guest', saidMode)).not.toMatchObject({ status: 'stopped' });
              }
              savedSignIn = null;
            }
            expect(child.exitCode === null && child.signalCode === null).toBe(true);
            sessions.set(tracked.trackingKey, tracked);
          }
          const withdrawal = rpc.handleRequest({
            method: `machine:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`,
            authorization: MACHINE_ACCESS_LOSS_SERVER_ORIGIN,
            params: { v: 1, subjectAccountId: 'guest' },
            machineAdmission: {
              actorAccountId: 'owner',
              custodianAccountId: 'owner',
              role: 'manage',
              machineId: 'machine',
              installationId: installation.installationId,
              encryptionMode,
            },
          });
          if (turn === 'stopped') {
            expect(await stopAs('another-guest')).not.toMatchObject({
              status: 'stopped',
            });
            expect(child.exitCode === null && child.signalCode === null).toBe(
              true,
            );
            expect(await stopAs('guest')).toMatchObject({ status: 'stopped' });
          }
          if (turn === 'running') {
            await pause(300);
            // Admitted work finishes: the runner is still alive while its turn runs.
            expect(child.exitCode === null && child.signalCode === null).toBe(
              true,
            );
            await push(idle);
          }
          expect(
            await Promise.race([
              withdrawal,
              pause(8000).then(() => 'no answer'),
            ]),
          ).toEqual({ kind: 'settled' });
          expect(sessions.size).toBe(0);
          await exited;
        } finally {
          if (child.exitCode === null && child.signalCode === null)
            child.kill('SIGKILL');
          await exited;
          sessions.clear();
          await runtime.stopControlServer();
          await custody.close();
        }
      },
    );
  },
  20_000,
);
