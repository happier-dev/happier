import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { MACHINE_ACCESS_LOSS_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { sealAdmittedMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import type { StoredCredentials } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { readProcessIdentityByPid } from '../processIdentity';
import { readKeptScopedSession, hashProcessCommand, readSessionMarker, removeSessionMarker, writeSessionMarker } from '../sessionRegistry';
import { createRunnerIsolationIdentity } from '../agentRuntime/runnerIsolationIdentity';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { createLiveWorkProducerGroup, createManagedActivityInventory, type LiveWorkProducerV1 } from '../lifecycle/managedActivity';
import { buildTrackedSessionFromMarker } from '../sessions/trackedSessionFromMarker';
import { persistAcceptedSpawnMarker } from '../spawn/persistAcceptedSpawnMarker';
import { readScopedSessionRequester } from '../spawn/scopedSessionLaunch';
import type { TrackedSession } from '../types';
import { readOrCreateInstallationIdentity } from '../identity/store';
import { registerSessionLifecycleRpcHandlers } from '@/rpc/handlers/sessionLifecycle';
import { MACHINE_SESSION_STOP_RPC_SCOPES } from '@/rpc/handlers/actionSpecRpcRegistration';
import { createMachineSessionStopLifecycleActionExecutor } from '@/session/actions/sessionLifecycleActions';
import { readTrackedSessionRequester } from '../sessionEncryption/requesterSessionAccountContextCustody';
import { createWorkspaceSyncRelationshipCredentialCustody, type RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { registerMachineAccessLossReceiver } from '../externalActions/registerMachineAccessLossReceiver';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { reopenEndedScopedSession, reopenWaitingScopedSessions, type ScopedReopenRequest } from '../sessions/reopenScopedSession';
import { readInstallationXWingPublicKey } from '../identity/readInstallationXWingPublicKey';
import { updateMachineRegistration } from '../machineIdentity/machineRegistrationStore';
import { readScopedSessionGrants } from '../spawn/readScopedSessionGrants';
import { ConnectedServicesBindingsIngressSchema } from '../connectedServices/parseConnectedServicesBindings';
import { readScopedConnectedAccountChoices } from '../spawn/scopedSessionLaunch';
import { createScopedWorkProofsV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { SESSION_CONNECTED_ACCOUNT_NEW_SESSION_REQUIRED } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { sealMachineSessionSecretGrantV1, sessionConnectedAccountPickProofRequestV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';
import { withProcessOwnerEnvironment } from '@/processes/ownerTag';
import { registerDaemonProcessesRpcHandlers } from '@/rpc/handlers/daemonProcesses';
import { createProcessActionExecutor } from '../processes/actions/processActionExecutor';
import { processRef } from '../processes/view/processRef';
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
// The runner still reports active input when the answer has settled but the Home has queued messages.
const waitingInput: SessionInputLiveWork = { session: 'settled', input: 'active', agents: 'settled', attention: 'settled' };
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
  // The daemon restarted while the share was withdrawn: the process marker is all that still names them.
  { turn: 'idle', encryptionMode: 'plain', scoped: true, restartedOn: 'restricted' },
  { turn: 'stopped', encryptionMode: 'plain', scoped: true, restartedOn: 'full' },
  // The owner of the computer ends it on their Processes page, whether or not the guest still has access.
  { turn: 'idle', encryptionMode: 'plain', ownerPresses: 'stop' },
  { turn: 'idle', encryptionMode: 'plain', scoped: true, ownerPresses: 'stop' },
  { turn: 'running', encryptionMode: 'plain', scoped: true, ownerPresses: 'kill' },
  // Their Resume still waits at the Home for this Machine: it was asked for before the owner's Stop.
  { turn: 'idle', encryptionMode: 'plain', scoped: true, restartedOn: 'full', ownerPresses: 'stop' },
  { turn: 'running', encryptionMode: 'plain', scoped: true, restartedOn: 'full', ownerPresses: 'kill' },
  // The same when the guest presses Stop; a Stop nobody pressed, such as for a restart, leaves their Resume waiting.
  { turn: 'running', encryptionMode: 'plain', scoped: true, restartedOn: 'full', guestStop: 'pressed' },
  { turn: 'idle', encryptionMode: 'plain', scoped: true, restartedOn: 'full', guestStop: 'for_a_restart' },
  { turn: 'running', encryptionMode: 'plain', scoped: true, restartedOn: 'full', renewal: 'pick' },
  { turn: 'running', encryptionMode: 'e2ee', scoped: true, restartedOn: 'full', renewal: 'pick' },
  { turn: 'running', encryptionMode: 'e2ee', scoped: true, restartedOn: 'full', renewal: 'pick', missingWorkKey: true },
  { turn: 'running', encryptionMode: 'plain', scoped: true, restartedOn: 'full', renewal: 'pick', afterEnd: 'stopped' },
  { turn: 'running', encryptionMode: 'plain', scoped: true, restartedOn: 'full', renewal: 'pick', afterEnd: 'refused_sign_in' },
  { turn: 'running', encryptionMode: 'e2ee', scoped: true, restartedOn: 'full', renewal: 'pick', afterEnd: 'stopped' },
  { turn: 'running', encryptionMode: 'e2ee', scoped: true, restartedOn: 'full', renewal: 'pick', afterEnd: 'refused_sign_in' },
  { turn: 'idle', encryptionMode: 'plain', scoped: true, restartedOn: 'full', renewal: 'wake' },
  { turn: 'running', encryptionMode: 'plain', scoped: true, restartedOn: 'full', renewal: 'wake' },
  { turn: 'running', encryptionMode: 'plain', scoped: true, restartedOn: 'full', renewal: 'auth_failure' },
  { turn: 'idle', encryptionMode: 'e2ee', scoped: true, restartedOn: 'full', renewal: 'wake' },
  { turn: 'running', encryptionMode: 'e2ee', scoped: true, restartedOn: 'full', renewal: 'wake' },
  { turn: 'running', encryptionMode: 'e2ee', scoped: true, restartedOn: 'full', renewal: 'auth_failure' },
  { turn: 'running', encryptionMode: 'e2ee', scoped: true, restartedOn: 'full', renewal: 'auth_failure', guestStop: 'pressed' },
  ...(process.platform !== 'win32' ? [
    { turn: 'idle', encryptionMode: 'plain', scoped: true, restartedOn: 'full', renewal: 'wake', stallsOnStop: true },
  ] as const : []),
] as const)(
  'ends a guest Session ($turn, $encryptionMode Machine, scoped $scoped, restarted on $restartedOn, owner presses $ownerPresses, guest Stop $guestStop, renewal $renewal, missing work key $missingWorkKey, stalls on Stop $stallsOnStop, after end $afterEnd) without using their Account sign-in',
  async ({ turn, encryptionMode, scoped = false, restartedOn, ownerPresses, guestStop, renewal, stallsOnStop, missingWorkKey, afterEnd }: Readonly<{
    missingWorkKey?: boolean;
    turn: 'idle' | 'running' | 'stopped'; encryptionMode: 'plain' | 'e2ee'; scoped?: boolean; restartedOn?: 'restricted' | 'full';
    afterEnd?: 'stopped' | 'refused_sign_in';
    ownerPresses?: 'stop' | 'kill'; guestStop?: 'pressed' | 'for_a_restart'; renewal?: 'wake' | 'auth_failure' | 'pick';
    stallsOnStop?: boolean }>) => {
    await withConfiguredDaemonTestHome(
      { prefix: 'access-loss-session-end-', ...(stallsOnStop ?
        { env: { HAPPIER_DAEMON_STOP_SESSION_WAIT_FOR_EXIT_MS: '300' } } : {}) },
      async ({ homeDir }) => {
        const diagnostics = vi.spyOn(logger, 'infoFile');
        const sessions = new Map<SessionTrackingKey, TrackedSession>();
        const installation = await readOrCreateInstallationIdentity();
        const credentials = {
          token: restartedOn === 'restricted' ? `header.${Buffer.from(JSON.stringify({ sub: 'owner', sid: 'installation-sign-in',
            restrictedMachine: { v: 1, homeId: 'home-identity', machineId: 'machine', installationId: installation.installationId },
            provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' } })).toString('base64url')}.signature`
            : renewal ? `header.${Buffer.from(JSON.stringify({ sub: 'owner', sid: 'installation-sign-in' })).toString('base64url')}.signature`
              : 'fixture-owner',
          encryption: null,
        } satisfies StoredCredentials;
        const custody = createDaemonSessionMutationCustody({ credentials });
        let liveWork: LiveWorkProducerV1 | null = null;
        let recoverWaitingSessionStart: (sessionId: string, startedFor?: ScopedReopenRequest) => Promise<void> = async () => {};
        const managedActivity = createManagedActivityInventory({ producers: [
          createLiveWorkProducerGroup(() => liveWork ? [liveWork] : null),
        ] });
        const sessionId = 'guest-session';
        let raw: ReturnType<typeof createSessionRecordFixture> | undefined;
        const admittedTarget = { homeId: 'home-identity', accountId: 'guest', sessionId, machineId: 'machine',
          installationId: installation.installationId };
        let resume = { requestId: 'before-the-stop', requestedAt: 5, status: 'waiting', admittedTarget };
        const selection = [{ serviceId: renewal === 'pick' ? 'happier.agent.codex/openai' : 'happier.agent.claude/anthropic', credential: {
          kind: 'connectedService' as const, service: renewal === 'pick' ? { pluginId: 'happier.agent.codex', localId: 'openai' }
            : { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work',
        } }];
        const sessionHome = { token: credentials.token, serverId: configuration.activeServerId, machineId: 'machine',
          serverHttpBaseUrl: configuration.apiServerUrl };
        const sessionKey = renewal && encryptionMode === 'e2ee' ? randomBytes(32) : undefined;
        const workKey = renewal === 'pick' && sessionKey && !missingWorkKey ? randomBytes(32) : undefined;
        const sessionCipher = sessionKey ? createSessionDataKeyCipher(sessionKey) : null;
        const sessionKeyDigest = sessionKey ? digestScopedSessionKey(sessionId, sessionKey) : undefined;
        const machineEnvelope = sessionKey && await sealAdmittedMachineInstallationDataKeyEnvelopeV1({
          dataKey: sessionKey, scope: { purpose: 'session', sessionId }, randomBytes,
          installation: { homeId: 'home-identity', accountId: 'owner', machineId: 'machine', installationId: installation.installationId,
            installationXWingPk: await readInstallationXWingPublicKey(installation) },
        });
        let granted: Awaited<ReturnType<typeof sealMachineSessionSecretGrantV1>> | undefined;
        let selectedGrant: typeof granted;
        const publishGrant = async (version: 1 | 2) => {
          const picked = renewal === 'pick' && version === 2;
          const sealed = await sealMachineSessionSecretGrantV1({
            issuer: { homeId: 'home-identity', accountId: 'guest' }, sessionCipher,
            subject: { v: 1, kind: 'session', sessionId, machineId: 'machine', installationId: installation.installationId,
              credential: { ...selection[0]!.credential, accountId: picked ? 'backup' : 'work' } },
            installationXWingPublicKey: Buffer.from(await readInstallationXWingPublicKey(installation), 'base64url'),
            content: { kind: 'connectedService', authenticationModeId: 'api-key',
              credentialRevision: `csr_${String(version).repeat(22)}`, payload: { v: 1, values: { token: `vendor-${version}` } } },
            randomBytes,
          });
          if (picked && workKey) {
            selectedGrant = { ...sealed, scopedWorkProofs: createScopedWorkProofsV1(
              sessionConnectedAccountPickProofRequestV1('home-identity', 'guest', sealed), [workKey],
            ) };
          } else if (picked) selectedGrant = sealed;
          else granted = sealed;
        };
        let grantReads = 0;
        const nextMessageId = renewal === 'auth_failure' ? 'guest-sends-again' : 'before-the-stop';
        let hasNextMessage = renewal !== 'auth_failure';
        if (renewal) {
          await updateMachineRegistration(current => ({ ...current, accountId: 'owner', machineId: 'machine', confirmedByServer: true }));
          await publishGrant(1);
        }
        vi.spyOn(axios, 'post').mockImplementation(async (url, body, request) => {
          const { pathname } = new URL(String(url));
          if (renewal && pathname === `/v1/sessions/${sessionId}/machine-secret-grants`) {
            expect(request?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('home-signed-spawn');
            expect(body).toMatchObject({ operation: 'read', sessionId });
            grantReads++;
            return { status: 200, data: { ok: true, grants: [granted, selectedGrant].filter(grant => grant !== undefined) } };
          }
          if (pathname !== `/v2/sessions/${sessionId}/pending/activation/fail`) throw new Error(`Unexpected Home write ${pathname}`);
          expect(body).toMatchObject({ requestId: resume.requestId, requestedAt: resume.requestedAt });
          resume = { ...resume, status: 'failed' };
          return { status: 200, data: { ok: true, didFail: true } };
        });
        vi.spyOn(axios, 'get').mockImplementation(async (url, request) => {
          const path = new URL(String(url)).pathname;
          if (renewal && path === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { pending: [
            { localId: 'earlier-answer', status: 'discarded', createdAt: 4, requestedAction: { v: 1, kind: 'send_now' } },
            ...(hasNextMessage ? [{ localId: nextMessageId, status: 'queued', createdAt: 5,
              requestedAction: { v: 1, kind: renewal === 'auth_failure' ? 'send_now' : 'enqueue' } }] : []),
          ] } };
          // Beside the start the Home signed for the guest, it shows this Machine their Session.
          if ((ownerPresses || guestStop || renewal) && restartedOn && request?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] && path === `/v2/sessions/${sessionId}`) return { status: 200, data: {
            session: createSessionRecordFixture({ id: sessionId, encryptionMode: renewal ? encryptionMode : 'plain',
              ...(sessionKey ? { metadataLayoutVersion: 0 } : { metadataLayoutVersion: 1,
                share: null, ownerMetadata: { t: 'plain', v: { v: 1 } } }),
              ...(renewal ? {} : { pendingActivationAuthorization: resume as never }) }),
            accessKey: { machineEnvelope: machineEnvelope ? Buffer.from(machineEnvelope).toString('base64') : null },
            restrictedRuntimeAdmission: { v: 1 } } };
          // Home never gives a guest's Session to the owner of the computer.
          if (renewal && path === `/v2/sessions/${sessionId}`) {
            return { status: 404, data: { error: 'Session not found' } };
          }
          if (path.includes('/v2/sessions/') && (ownerPresses || guestStop || renewal))
            throw Object.assign(new Error('Not found'), { isAxiosError: true, response: { status: 404, data: { error: 'Session not found' } } });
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
          recoverWaitingSessionStart: (session, startedFor) => recoverWaitingSessionStart(session, startedFor),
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
          resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home-identity', machineId: 'machine' }),
          resolveRequesterSessionRuntimeContext: async () => null,
          releaseRequesterSessionRuntimeContext: async (context) => {
            await context.dispose();
          },
          onMachineAccessLossReceiverReady: (options) => {
            receiverOptions = options;
          },
          processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0' },
          readLiveWorkInventory: managedActivity.read,
        });
        liveWork = runtime.sessionLiveWorkProducer;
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
              resolveHomeServerIdentityId: async () => 'home-identity',
              // The owner's signed share no longer names the guest.
              ...(encryptionMode === 'e2ee' ? { readOwnerShareCustody: () => ({
                installed: { token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature` },
                read: async () => ({ accountId: 'owner', contentRoot: new Uint8Array(32).fill(7),
                  readHistory: async () => null, statement: undefined }),
              }) } : {}),
            }),
        });
        if (!receiverOptions)
          throw new Error('Runtime did not publish its access-loss receiver');
        registerMachineAccessLossReceiver(rpc, {
          ...receiverOptions,
          machineId: 'machine',
          // As the Machine client adds it.
          happyHomeDir: configuration.happyHomeDir,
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
        const stopAs = async (actorAccountId: string, saidMode: 'plain' | 'e2ee' = encryptionMode, params = {}) =>
          await rpc.handleRequest({
            method: `machine:${RPC_METHODS.STOP_SESSION}`,
            authorization: { kind: 'session.write', sessionId },
            params: { sessionId, ...params },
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
          ['-e', stallsOnStop
            ? "process.on('SIGTERM', () => process.send('graceful')); process.send('ready'); setInterval(() => {}, 1000)"
            : "process.send('ready'); setInterval(() => {}, 1000)"],
          { stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
            env: withProcessOwnerEnvironment(process.env, { kind: 'session', sessionId }) },
        );
        const exited = once(child, 'exit');
        let gracefulStopSeen = false;
        child.on('message', message => { if (message === 'graceful') gracefulStopSeen = true; });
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
          const teamService = 'happier.agent.claude/claude-subscription';
          const teamBinding = { source: 'team_resource', resourceId: 'team-connection', deliveryMode: 'brokered' } as const;
          let tracked: TrackedSession = {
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
          if (restartedOn) {
            // The start the guest's Home signed, and the marker the daemon that ran it left behind.
            const start: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'home-signed-spawn', binding: {
                actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: renewal ? encryptionMode : 'plain',
                accountId: 'guest', custodianAccountId: 'owner', serverIdentityId: 'home-identity', machineId: 'machine',
                installationId: installation.installationId, requestId: 'guest-start', requestEnvelopeDigest: 'a'.repeat(43),
                target: { kind: 'machine', machineId: 'machine' }, restrictedTarget: true,
                ...(sessionKey ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [] } : {}),
            } };
            const scopedSessionRequester = sessionKeyDigest
              ? { homeServerIdentityId: 'home-identity', attribution: { ...requester, serverId: 'home-identity' }, start, sessionKeyDigest,
                ...(workKey ? { guestWorkKey: Buffer.from(workKey).toString('base64'), startConnectedAccounts: selection.map(({ credential }) => credential) } : {}) }
              : readScopedSessionRequester({ token: credentials.token, options: {
                spawnActionContext: { externalActionExecutionAuthorization: start },
              } });
            await persistAcceptedSpawnMarker({
              trackedSession: { ...tracked, scopedSessionRequester, spawnOptions: { directory: homeDir,
                ...(renewal ? { resume: 'same-vendor-conversation' } : {}),
                ...(renewal === 'pick' ? { connectedServices: { v: 2, bindingsByServiceId: {
                  [selection[0]!.serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' },
                  [teamService]: teamBinding,
                } } } : {}),
                backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } } },
              deviceLocalSecretStorage: await readOrCreateDeviceLocalSecretStorage({ path: join(homeDir, 'fixture-secret.key') }),
            });
            const marker = await readSessionMarker(tracked.trackingKey);
            if (!marker) throw new Error('Missing Session marker');
            tracked = buildTrackedSessionFromMarker({ marker, startedByFallback: 'reattached', reattachedFromDiskMarker: true });
            const origin = { serverIdentityId: 'home-identity', machineId: 'machine' };
            // Its next native launch still runs as the guest, with no Home to ask.
            expect(await createRunnerIsolationIdentity({ signal: new AbortController().signal, serverId: configuration.activeServerId,
              serverBaseUrl: configuration.apiServerUrl, machineId: 'machine', sessionId, credentials, custodianAccountId: 'owner',
              tracked, origin, readOrigin: async () => origin, isCurrent: () => true,
              resolveRuntime: async () => null, releaseRuntime: async () => {},
            }).resolve()).toEqual({ kind: 'isolated', separationRequired: true,
              requester: { ...requester, serverId: 'home-identity' } });
          }
          if (renewal) {
            const read = await readScopedSessionGrants(sessionHome, sessionId, tracked.scopedSessionRequester!,
              { connectedSelection: selection });
            if (!read || !('grants' in read)) throw new Error('The original Session grant did not open');
            tracked.lentConnectedAccounts = read.grants.connectedServices;
          }
          sessions.set(tracked.trackingKey, tracked);
          if (!restartedOn) await writeSessionMarker({
            trackingKey: tracked.trackingKey,
            pid,
            happySessionId: sessionId,
            startedBy: 'daemon',
            processStartTimeMs: identity.processStartTimeMs,
            processCommandHash: hashProcessCommand(identity.command),
          });
          await push(turn === 'idle' ? renewal ? waitingInput : idle : working);
          const started: string[] = [];
          // What a new daemon does once it is connected.
          const connect = () => reopenWaitingScopedSessions({ token: credentials.token, serverId: configuration.activeServerId,
            machineId: 'machine', serverHttpBaseUrl: configuration.apiServerUrl, spawnSession: async options => {
              started.push(options.scopedSessionReopen!.waitingMessageId); return { type: 'success', sessionId }; } });
          if (renewal) {
            const tokens: (string | undefined)[] = [];
            const checkedWaitingInput = Promise.withResolvers<void>();
            recoverWaitingSessionStart = (session, startedFor) => reopenEndedScopedSession({ ...sessionHome,
              spawnSession: async options => {
                expect(options.resume).toBe('same-vendor-conversation');
                const reopen = options.scopedSessionReopen!;
                expect(reopen.sessionId).toBe(sessionId);
                expect(reopen.requester.attribution.accountId).toBe('guest');
                const choices = renewal === 'pick'
                  ? readScopedConnectedAccountChoices(ConnectedServicesBindingsIngressSchema.parse(options.connectedServices), reopen.requester.automaticConnectedServices)
                  : { connectedSelection: selection };
                expect(choices?.connectedSelection[0]?.credential.accountId).toBe(renewal === 'pick' ? 'backup' : 'work');
                if (!choices) throw new Error('The saved account choice is missing');
                const read = await readScopedSessionGrants(sessionHome, session, reopen.requester, choices);
                if (!read || !('grants' in read)) throw new Error('The renewed Session grant did not open');
                tokens.push(read.grants.connectedServices.get(selection[0]!.serviceId)?.content.payload.values.token);
                started.push(reopen.waitingMessageId);
                return { type: 'success', sessionId };
              },
            }, session, startedFor).then(checkedWaitingInput.resolve, checkedWaitingInput.reject);
            expect(tracked.lentConnectedAccounts!.get(selection[0]!.serviceId)?.content.payload.values.token).toBe('vendor-1');
            if (renewal === 'pick') {
              const pick = { sessionId, agentId: 'codex', bindings: { v: 2 as const, bindingsByServiceId: {
                [selection[0]!.serviceId]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'backup' },
              } } };
              const admitted = { signal: new AbortController().signal, callerAuthority: 'present_user' as const,
                authorization: { kind: 'session.write' as const, sessionId, authority: 'sessionOwner' as const },
                machineAdmission: { ...admittedTarget, actorAccountId: 'guest', custodianAccountId: 'owner',
                  role: 'use' as const, encryptionMode },
              };
              if (afterEnd) {
                if (afterEnd === 'stopped') {
                  expect(await runtime.stopSession(sessionId, { stopIntent: 'explicit_stop' })).toMatchObject({ status: 'stopped' });
                } else {
                  hasNextMessage = false;
                  granted = undefined;
                  const response = await fetch(`http://127.0.0.1:${runtime.controlPort}/connected-service-runtime-auth/failure`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-happier-daemon-token': runtime.controlToken },
                    body: JSON.stringify({ sessionId, classification: {
                      kind: 'auth_expired', groupId: null, profileId: 'work', serviceId: selection[0]!.serviceId,
                      expectedCredentialRevision: 'csr_' + '1'.repeat(22), providerAccessWithdrawn: true,
                      resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error',
                    } }),
                  });
                  expect(await response.json()).toMatchObject({ ok: true, result: { status: 'scoped_access_ended' } });
                  await push(waitingInput);
                }
                await exited;
                await vi.waitFor(() => expect(sessions.has(tracked.trackingKey)).toBe(false));
                if (afterEnd === 'stopped') await removeSessionMarker(tracked.trackingKey);
                await publishGrant(2);
                expect(await runtime.switchScopedSessionConnectedAccount(pick, { ...admitted,
                  machineAdmission: { ...admitted.machineAdmission, actorAccountId: 'owner' },
                })).toEqual({ ok: false, errorCode: 'profile_action_required' });
                expect(await runtime.switchScopedSessionConnectedAccount(pick, admitted)).toMatchObject({ ok: true, action: 'metadata_updated' });
                const kept = await readKeptScopedSession(sessionId);
                expect(kept?.respawn.connectedServices).toMatchObject(pick.bindings);
                expect(kept?.scopedSessionRequester.attribution.accountId).toBe('guest');
                if (afterEnd === 'stopped') expect(kept?.personStoppedAt).toEqual(expect.any(Number));
                expect(started).toEqual([]);
                const missingId = 'guest-session-with-no-kept-start';
                expect(await runtime.switchScopedSessionConnectedAccount({ ...pick, sessionId: missingId }, {
                  ...admitted, authorization: { ...admitted.authorization, sessionId: missingId },
                })).toEqual({ ok: false, errorCode: 'session_not_found' });

                if (afterEnd === 'refused_sign_in') {
                  hasNextMessage = true;
                  await recoverWaitingSessionStart(sessionId);
                  expect({ started, tokens }).toEqual({ started: [nextMessageId], tokens: ['vendor-2'] });
                }
                return;
              }
              expect(await runtime.switchScopedSessionConnectedAccount(pick)).toEqual({ ok: false, errorCode: 'profile_action_required' });
              expect(await runtime.switchScopedSessionConnectedAccount(pick, { ...admitted, callerAuthority: 'account_automation' }))
                .toEqual({ ok: false, errorCode: 'profile_action_required' });
              if (missingWorkKey) {
                expect(await runtime.switchScopedSessionConnectedAccount(pick, admitted))
                  .toEqual({ ok: false, errorCode: SESSION_CONNECTED_ACCOUNT_NEW_SESSION_REQUIRED });
                return;
              }
              await publishGrant(2);
              const proved = selectedGrant!;
              const { scopedWorkProofs: _proof, ...unproved } = proved;
              if (encryptionMode === 'e2ee') {
                selectedGrant = unproved;
                expect(await runtime.switchScopedSessionConnectedAccount(pick, admitted))
                  .toEqual({ ok: false, errorCode: 'profile_action_required' });
              }
              selectedGrant = { ...proved, installationId: 'other-installation' };
              expect(await runtime.switchScopedSessionConnectedAccount(pick, admitted))
                .toEqual({ ok: false, errorCode: 'profile_action_required' });
              selectedGrant = { ...proved, sessionId: 'another-session' };
              expect(await runtime.switchScopedSessionConnectedAccount(pick, admitted))
                .toEqual({ ok: false, errorCode: 'profile_action_required' });
              const claude = await sealMachineSessionSecretGrantV1({
                issuer: { homeId: 'home-identity', accountId: 'guest' }, sessionCipher,
                subject: { v: 1, kind: 'session', sessionId, machineId: 'machine', installationId: installation.installationId,
                  credential: { kind: 'connectedService', service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
                    accountId: 'claude-work' } },
                installationXWingPublicKey: Buffer.from(await readInstallationXWingPublicKey(installation), 'base64url'),
                content: { kind: 'connectedService', authenticationModeId: 'setup-token',
                  credentialRevision: `csr_${'3'.repeat(22)}`, payload: { v: 1, values: { setupToken: 'setup-token' } } },
                randomBytes,
              });
              selectedGrant = workKey ? { ...claude, scopedWorkProofs: createScopedWorkProofsV1(
                sessionConnectedAccountPickProofRequestV1('home-identity', 'guest', claude), [workKey],
              ) } : claude;
              expect(await runtime.switchScopedSessionConnectedAccount({ sessionId, agentId: 'claude', bindings: { v: 2,
                bindingsByServiceId: { 'happier.agent.claude/claude-subscription': {
                  source: 'connected', selection: 'profile', profileId: 'claude-work',
                } } } }, admitted)).toEqual({ ok: false, errorCode: 'connected_account_own_machine_required' });
              selectedGrant = proved;
              expect(await runtime.switchScopedSessionConnectedAccount(pick, { ...admitted,
                machineAdmission: { ...admitted.machineAdmission, actorAccountId: 'owner' },
              })).toEqual({ ok: false, errorCode: 'profile_action_required' });
              const readsBeforePick = grantReads;
              expect(await runtime.switchScopedSessionConnectedAccount(pick, admitted)).toMatchObject({ ok: true, action: 'restart_requested' });
              expect(grantReads - readsBeforePick).toBe(1);
              expect(tracked.lentConnectedAccounts!.get(selection[0]!.serviceId)?.content.payload.values.token).toBe('vendor-1');
            }
            if (renewal === 'auth_failure') {
              const response = await fetch(`http://127.0.0.1:${runtime.controlPort}/connected-service-runtime-auth/failure`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-happier-daemon-token': runtime.controlToken },
                body: JSON.stringify({ sessionId, classification: {
                  kind: 'auth_expired', groupId: null, profileId: 'work', serviceId: selection[0]!.serviceId,
                  expectedCredentialRevision: 'csr_' + '1'.repeat(22), providerAccessWithdrawn: true,
                  resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error',
                } }),
              });
              expect(await response.json()).toMatchObject({ ok: true, result: {
                status: 'scoped_access_ended', transcriptEvent: {
                  type: 'connected-service-runtime-auth-recovery', status: 'cancelled', terminal: true,
                  serviceId: selection[0]!.serviceId, profileId: 'work', reason: 'provider_access_withdrawn',
                },
              } });
              expect(child.exitCode === null && child.signalCode === null).toBe(true);
              expect(started).toEqual([]);
              if (guestStop) {
                expect(await runtime.stopSession(sessionId, { stopIntent: 'explicit_stop' })).toMatchObject({ status: 'stopped' });
                await exited;
                await publishGrant(2);
                await runtime.onScopedSessionGrantPublished(sessionId);
                await connect();
                expect((await readKeptScopedSession(sessionId))?.personStoppedAt).toEqual(expect.any(Number));
                expect(started).toEqual([]);
                return;
              }
            }
            // Home receives the guest's replacement on Send, then queues the distinct new input.
            if (renewal !== 'pick') {
              await publishGrant(2);
              await runtime.onScopedSessionGrantPublished(sessionId);
            }
            hasNextMessage = true;
            expect(grantReads).toBeGreaterThanOrEqual(2);
            if (turn === 'running') {
              expect(child.exitCode === null && child.signalCode === null).toBe(true);
              expect(started).toEqual([]);
              await push(waitingInput);
            }
            const [, exitSignal] = await exited;
            if (stallsOnStop) expect({ gracefulStopSeen, exitSignal }).toEqual({ gracefulStopSeen: true, exitSignal: 'SIGKILL' });
            await checkedWaitingInput.promise;
            expect((await readKeptScopedSession(sessionId))?.personStoppedAt).toBeUndefined();
            expect({ started, tokens }).toEqual({ started: [nextMessageId], tokens: ['vendor-2'] });
            if (renewal === 'pick') {
              const kept = await readKeptScopedSession(sessionId);
              expect(kept?.respawn.connectedServices).toMatchObject({ bindingsByServiceId: {
                [selection[0]!.serviceId]: { source: 'connected', profileId: 'backup' },
                [teamService]: teamBinding,
              } });
              if (!kept?.scopedSessionRequester) throw new Error('The Session start was not kept');
              // Home stops returning the withdrawn loan at the next acquisition.
              selectedGrant = undefined;
              const selected = [{ ...selection[0]!, credential: { ...selection[0]!.credential, accountId: 'backup' } }];
              expect(await readScopedSessionGrants(sessionHome, sessionId, kept.scopedSessionRequester, { connectedSelection: selected }))
                .toEqual({ connectedAccountMissing: true });
              const automatic = await readScopedSessionGrants(sessionHome, sessionId, kept.scopedSessionRequester, {
                connectedSelection: [], automaticConnectedServices: [selection[0]!.serviceId],
              });
              expect(automatic && 'grants' in automatic
                && automatic.grants.connectedServices.get(selection[0]!.serviceId)?.content.payload.values.token).toBe('vendor-1');
            }
            return;
          }
          if (guestStop) {
            expect(await stopAs('guest', encryptionMode, guestStop === 'pressed' ? { stopIntent: 'explicit_stop' } : {}))
              .toMatchObject({ status: 'stopped' });
            await exited;
            await connect();
            expect({ started, resume: resume.status }).toEqual(guestStop === 'pressed'
              ? { started: [], resume: 'failed' } : { started: ['before-the-stop'], resume: 'waiting' });
            // Only their own Stop is kept with what runs the Session again.
            expect((await readKeptScopedSession(sessionId))?.personStoppedAt).toEqual(guestStop === 'pressed' ? expect.any(Number) : undefined);
            return;
          }
          if (ownerPresses) {
            // The same parts the daemon joins for its Processes page.
            const target = { serverId: 'home-identity', machineId: 'machine', installationId: installation.installationId,
              custodianAccountId: 'owner' };
            registerDaemonProcessesRpcHandlers(rpc, { target: () => target, view: {} as never,
              actions: createProcessActionExecutor({ ownership: runtime.processOwnershipRuntime, leftBehind: runtime.processLeftBehindPass,
                allProcessesVisible: () => false, requesterForOwner: () => null, prepareKill: runtime.processActionLifecycle.prepareKill,
                stopOwner: async (root, execution) => root.owner.kind === 'session' && await runtime.processActionLifecycle.stopExactSession({
                  sessionId: root.owner.sessionId, pid: root.pid, start: root.start, ...execution }) }) });
            const owners = await runtime.processOwnershipRuntime.readOwners({ freshness: 'fresh' });
            const runner = owners.status === 'ok' ? owners.roots.find(root => root.pid === pid) : undefined;
            if (!runner) throw new Error('The guest Session is not on the Processes page');
            const press = (actorAccountId: string) => rpc.handleRequest({
              method: `machine:${ownerPresses === 'stop' ? RPC_METHODS.MACHINES_PROCESSES_STOP : RPC_METHODS.MACHINES_PROCESSES_KILL}`,
              callerAuthority: 'present_user',
              params: { machineId: 'machine', ...(ownerPresses === 'kill' ? { tree: true } : {}),
                targets: [{ ref: processRef(pid, runner.start), expect: { level: 'proven', owner: runner.owner } }] },
              machineAdmission: { actorAccountId, custodianAccountId: 'owner', role: 'use', machineId: 'machine',
                installationId: installation.installationId, encryptionMode },
            });
            expect(await press('another-guest')).toMatchObject({ status: 'refused' });
            expect(child.exitCode === null && child.signalCode === null).toBe(true);
            expect(await press('owner')).toMatchObject({ status: 'ended', outcomes: [{ outcome: 'ended' }] });
            await exited;
            // An asked-for stop: the exit is no crash, so nothing starts it again.
            expect(tracked.stopRequestedAtMs).toEqual(expect.any(Number));
            expect(sessions.size).toBe(0);
            if (restartedOn) {
              await connect();
              expect(started).toEqual([]);
              // The guest reads why their message waits no longer, and may ask again.
              expect(resume.status).toBe('failed');
              resume = { requestId: 'after-the-stop', requestedAt: 6, status: 'waiting', admittedTarget };
              await connect();
              expect(started).toEqual(['after-the-stop']);
            }
            return;
          }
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
          const askAsHome = (params: object) => rpc.handleRequest({
            method: `machine:${RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS}`,
            authorization: MACHINE_ACCESS_LOSS_SERVER_ORIGIN,
            params: { v: 1, ...params },
            machineAdmission: {
              actorAccountId: 'owner',
              custodianAccountId: 'owner',
              role: 'manage',
              machineId: 'machine',
              installationId: installation.installationId,
              encryptionMode,
            },
          });
          // The Sync links of guests with their own Linux user are stored under the Home's identity.
          const [guestLink, secondLink] = await Promise.all(['guest', 'second-guest'].map(async accountId => {
            const attribution = { ...requester, accountId, serverId: 'home-identity' };
            return (await createWorkspaceSyncRelationshipCredentialCustody({ happyHomeDir: configuration.happyHomeDir,
              relationshipId: `${accountId}-link`, attribution, credentials: { token: accountId, encryption: null },
              executionIdentity: { kind: 'isolated', requester: attribution, separationRequired: true } })).path;
          }));
          if (restartedOn) {
            // On reconnect the Home withdraws from whoever is named here. This stand-in runner answers no read, so coverage stays open.
            expect(await askAsHome({ kind: 'requesters' })).toMatchObject({ kind: 'requesters', accountIds: expect.arrayContaining(['guest', 'second-guest']) });
          }
          const withdrawal = askAsHome({ subjectAccountId: 'guest' });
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
          await expect(access(guestLink!)).rejects.toMatchObject({ code: 'ENOENT' });
          await expect(access(secondLink!)).resolves.toBeUndefined();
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
