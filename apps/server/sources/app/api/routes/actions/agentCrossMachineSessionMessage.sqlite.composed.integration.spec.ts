import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { Server, type Socket } from 'socket.io';
import { io as connectSocket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import {
  AccountSettingsSchema,
  decodeBase64,
  encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { OTHER_PERSON_MACHINE_REACH_ERROR_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import type { MachineReachV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { readSessionInputRequestV1, settleSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { projectSessionInputRepliesFromTurnInTx } from '@/app/session/messages/sessionMessageReply';
import { materializeNextPendingMessage } from '@/app/session/pending/materializeNextPendingMessage';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import {
  createAuthenticatedFakeSocket,
  createSocketRoomDiscoveryHarness,
  getSocketHandler,
} from '@/app/api/testkit/socketHarness';
import { qualifyCurrentAccountStoredContentSocket } from '@/app/api/testkit/accountStoredContentCompatibility';
import { registerSocketRpcHandlers } from '@/app/api/socket/rpc/registerSocketRpcHandlers';
import { getAccountSessionSocketRoom } from '@/app/api/socketRooms';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerAccountSettingsRoutes } from '../account/registerAccountSettingsRoutes';
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { registerAutomationActionIndexRoutes } from '../automations/registerAutomationActionIndexRoutes';
import { featuresRoutes } from '../features/featuresRoutes';
import { artifactsRoutes } from '../artifacts/artifactsRoutes';
import { machinesRoutes } from '../machines/machinesRoutes';
import { sessionRoutes } from '../session/sessionRoutes';
import { sessionPendingRoutes } from '../session/pendingRoutes';
import { ApiMachineClient } from '../../../../../../cli/src/api/apiMachine';
import { RpcHandlerManager } from '../../../../../../cli/src/api/rpc/RpcHandlerManager';
import { registerMachineSessionRpcHandlers } from '../../../../../../cli/src/api/machine/rpcHandlers.sessions';
import type { RpcRequest } from '../../../../../../cli/src/api/rpc/types';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { prepareExternalActionRequesterAccountAuthorizationResult } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { projectSessionActionIssuerRefusal } from '../../../../../../cli/src/api/externalActionIssuerRefusal';
import { createActionToolExecutorBridge } from '../../../../../../cli/src/agent/tools/happierTools/createActionToolExecutorBridge';
import type { AgentRuntimeDaemonServiceRequestV1 } from '../../../../../../cli/src/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createDaemonSessionAccountActionExecutor } from '../../../../../../cli/src/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { readMachineSelectorIds } from '../../../../../../cli/src/daemon/externalActions/reconcileExternalActionTarget';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createCliApprovalsArtifactStore } from '../../../../../../cli/src/session/actions/approvals/artifactStore';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { createActionSettingsProvider } from '../../../../../../cli/src/settings/actionsSettingsProvider';
import { createTestMetadata } from '../../../../../../cli/src/testkit/backends/sessionMetadata';

type Operation = Extract<
  AgentRuntimeDaemonServiceRequestV1['operation'],
  { kind: 'action.execute' }
>;

// Issue #1060. The whole journey of an Agent in a Session on Machine m1 sending
// input to a Session of the same Account hosted on Machine m2: the MCP tool
// bridge, the m1 daemon executor and its reach decision, the Home-signed root,
// Home's signed HTTP reads, the installed Machine's signed admission event and
// Home's durable Pending owner. Only Socket.IO delivery, the installation key
// file and the Session publisher lookup are substituted.
describe('Agent Session message to a Session on another Machine', () => {
  let harness: LightSqliteHarness;
  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-agent-cross-machine-message-',
      initAuth: true,
      initEncrypt: true,
      env: {
        AUTH_REQUIRED_LOGIN_PROVIDERS: '',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '1',
      },
    });
  }, 300_000);
  afterAll(async () => {
    await harness?.close();
  });

  async function journey() {
    const account = await db.account.create({
      data: { publicKey: null, encryptionMode: 'plain' },
    });
    const otherAccount = await db.account.create({
      data: { publicKey: null, encryptionMode: 'plain' },
    });
    const homeId = await getOrCreateServerIdentityId();
    // A daemon is a paired terminal: Account automation, never a present person.
    const token = await auth.createToken(account.id, undefined, {
      signIn: { none: 'readiness' },
      kind: 'terminal',
      authority: 'account_automation',
    });
    const credentials = { token, encryption: null };
    const createMachine = async (accountId: string, host: string) => {
      const keys = nacl.sign.keyPair();
      const machine = await db.machine.create({
        data: {
          id: crypto.randomUUID(),
          accountId,
          active: true,
          lastActiveAt: new Date(),
          metadata: encodePlainMachineStoredContent({
            host,
            platform: 'linux',
            happyCliVersion: 'test',
            homeDir: `/home/${host}`,
            happyHomeDir: `/home/${host}/.happier`,
          }),
          metadataVersion: 1,
          daemonStateVersion: 0,
          dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
          installationId: crypto.randomUUID(),
          installationPublicKey: new Uint8Array(keys.publicKey),
          operationProtocolCapabilities: {
            sessionInputAdmission: { protocolVersions: [1, 2] },
            requesterExecutionIsolation: { protocolVersions: [1] },
          },
          operationProtocolCapabilitiesRevision: 1,
        },
      });
      return { ...machine, installationId: machine.installationId!, keys };
    };
    const createSession = async (
      owner: string,
      machine: Awaited<ReturnType<typeof createMachine>>,
    ) => {
      const fields = buildSessionMetadataEnvelopeCreateFields({
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        credentials,
        accountEncryptionMode: 'plain',
        storedContentMode: 'plain',
        metadata: createTestMetadata({ machineId: machine.id }),
        agentState: null,
      });
      const session = await db.session.create({
        data: {
          accountId: owner,
          tag: crypto.randomUUID(),
          active: true,
          lastActiveAt: new Date(),
          encryptionMode: 'plain',
          metadataLayoutVersion: fields.metadataLayoutVersion,
          metadata: fields.sharedMetadata.ciphertext,
          ownerMetadata: JSON.stringify(fields.ownerMetadata),
          agentState: fields.agentState,
        },
      });
      await db.accessKey.create({
        data: {
          accountId: owner,
          machineId: machine.id,
          sessionId: session.id,
          data: 'opaque-session-key',
        },
      });
      await db.session.update({
        where: { id: session.id },
        data: {
          runtimeMachineTarget: {
            homeId,
            accountId: owner,
            sessionId: session.id,
            machineId: machine.id,
            installationId: machine.installationId,
          },
        },
      });
      return session;
    };
    const m1 = await createMachine(account.id, 'm1');
    const m2 = await createMachine(account.id, 'm2');
    const foreignMachine = await createMachine(otherAccount.id, 'foreign');
    const s1 = await createSession(account.id, m1);
    const s2 = await createSession(account.id, m2);
    const foreign = await createSession(otherAccount.id, foreignMachine);
    const hosts = new Map([
      [s1.id, m1.id],
      [s2.id, m2.id],
      [foreign.id, foreignMachine.id],
    ]);
    const resolveCurrentSessionMachine = async ({
      sessionId,
    }: Readonly<{ sessionId: string }>) => hosts.get(sessionId) ?? null;

    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(app);
    enableErrorHandlers(app);
    app.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
    enableAuthentication(app);
    registerExternalActionRoutes(app, {
      dispatch: async () => ({
        kind: 'placement_error',
        code: 'target_unavailable',
      }),
    });
    registerAutomationActionIndexRoutes(app);
    registerAccountEncryptionRoutes(app);
    registerAccountSettingsRoutes(app);
    registerAccountProfileRoute(app);
    machinesRoutes(app);
    artifactsRoutes(app);
    sessionRoutes(app);
    sessionPendingRoutes(app);
    featuresRoutes(app);
    const requests: {
      method: string;
      path: string;
      status: number;
      signed: boolean;
      refusal?: string;
    }[] = [];
    const refusals = new WeakMap<object, string>();
    let onForeignMessage: (() => Promise<void>) | undefined;
    app.addHook('onSend', async (request, reply, payload) => {
      if (reply.statusCode >= 400 && typeof payload === 'string') refusals.set(request, payload.slice(0, 300));
      if (request.method === 'POST' && request.url === `/v2/sessions/${foreign.id}/pending` && reply.statusCode < 300) await onForeignMessage?.();
      return payload;
    });
    app.addHook('onResponse', async (request, reply) => {
      requests.push({
        method: request.method,
        path: request.url,
        status: reply.statusCode,
        signed:
          typeof request.headers[
            EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER
          ] === 'string',
        ...(refusals.has(request) ? { refusal: refusals.get(request) } : {}),
      });
    });
    const serverHttpBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    // m1's installed Machine socket: the production client signs, Home's handler verifies and admits.
    const socket = createAuthenticatedFakeSocket({
      nsp: { server: createSocketRoomDiscoveryHarness(async () => []) },
      data: {
        clientType: 'machine-scoped',
        machineId: m1.id,
        authAuthority: 'account_automation',
        [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: m1.installationId,
      },
    });
    qualifyCurrentAccountStoredContentSocket(socket);
    machineUpdateHandler(account.id, socket as unknown as Socket, {
      operationSocketBatchLimits: {
        ok: true,
        limits: { maxItems: 200, maxSerializedBytes: 524_288 },
      },
      resolveCurrentSessionMachine,
    });
    const admissions: unknown[] = [];
    const machineClient = new ApiMachineClient(token, {
      id: m1.id,
      encryptionMode: 'plain',
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
    });
    Reflect.set(machineClient, 'socket', {
      connected: true,
      timeout: () => ({
        emitWithAck: async (event: string, payload: unknown) => {
          let response: unknown;
          await getSocketHandler(socket, event)(payload, (value: unknown) => {
            response = value;
          });
          admissions.push(response);
          return response;
        },
      }),
    });
    // Each daemon reads its own installation identity file; m2's receiver runs in m2's.
    const identityOf = (machine: Awaited<ReturnType<typeof createMachine>>) => ({
      version: 1 as const,
      installationId: machine.installationId,
      createdAt: 1,
      publicKey: Buffer.from(machine.keys.publicKey).toString('base64url'),
      privateKey: Buffer.from(machine.keys.secretKey).toString('base64url'),
    });
    const installedIdentity = new AsyncLocalStorage<ReturnType<typeof identityOf>>();
    vi.spyOn(
      installationStore,
      'readInstallationIdentityIfExistsSync',
    ).mockImplementation(() => installedIdentity.getStore() ?? identityOf(m1));

    const serverId = 'cross-machine-profile';
    const mints: string[] = [];
    const mintedMachines: string[] = [];
    let lastAdmission:
      | Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>
      | undefined;
    const execute = createDaemonSessionAccountActionExecutor({
      serverId,
      serverHttpBaseUrl,
      token,
      credentials,
      machineId: m1.id,
      // As the daemon preparer does: a root is minted for the Machine the executor
      // routed it to, else for the one its input names, else for the caller's own
      // Machine, always with m1 as its source.
      prepareExternalActionAuthorization: async (admission) => {
        mints.push(admission.operation.actionId);
        const machineId = admission.targetMachineId
          ?? readMachineSelectorIds(admission.operation.actionId, admission.operation.input)[0] ?? m1.id;
        mintedMachines.push(machineId);
        const target = { kind: 'machine' as const, machineId };
        const prepared =
          await prepareExternalActionRequesterAccountAuthorizationResult({
            actionId: admission.operation.actionId,
            input: admission.operation.input,
            requestId: admission.operation.requestId,
            target,
            machineId,
            sourceMachineId: m1.id,
            accountId: account.id,
            accountEncryptionMode: 'plain',
            tokenEpochHint: account.tokenEpoch,
            token,
            serverId,
            serverIdentityId: homeId,
            serverHttpBaseUrl,
            installationId: m1.installationId,
            privateKey: m1.keys.secretKey,
            sessionActionOrigin: admission.sessionActionOrigin,
            isCurrent: admission.isCallerCurrent,
          });
        // As the daemon preparer does, Home's typed refusal reaches the Agent unchanged.
        return 'ok' in prepared ? projectSessionActionIssuerRefusal(prepared, m1.id)
          : { authorization: prepared.authorization, target };
      },
      createExecutor: (getCurrentTurnWorkDepth) =>
        createCliActionExecutorFromCredentials({
          credentials,
          machineId: m1.id,
          serverId,
          serverApiUrl: serverHttpBaseUrl,
          serverIdentityId: homeId,
          externalActionMachineRequestPrivateKey: m1.keys.secretKey,
          externalActionMachineInstallationId: m1.installationId,
          getCurrentTurnWorkDepth,
          actionsSettingsProvider: createActionSettingsProvider({
            accountSettings: AccountSettingsSchema.parse({
              // Stop is opt-in for Agents; this person turned it on, as in the #1060 replay.
              actionsSettingsV1: { v: 1, actions: { 'session.stop': {
                enabledPlacements: [], disabledSurfaces: [], disabledPlacements: [],
                approvalRequiredSurfaces: [], toolExposureModes: {},
              } }, approvalWaivedSurfaces: { 'machines.terminal.write': ['agent'] } },
            }),
          }),
          pluginActionExecutionOwner: 'current_process',
          // The asking Session holds only the replies of its person's own Sessions.
          sessionActionRpcTransport: async () => { throw new Error('The asking Session holds no such reply'); },
          // As the installed daemon: its in-process transport reaches only m1.
          machineActionDirectTargetTransport: {
            machineId: m1.id,
            invoke: async (method) => {
              throw new Error(`m1 runs no local Machine RPC in this journey: ${method}`);
            },
          },
          machineAdmissionTransport: (request, options) => {
            lastAdmission = [request, options];
            return machineClient.enqueueSessionPendingByMachine(
              request,
              options,
            );
          },
        }),
    });
    const witness: Operation['witness'] = {
      turnId: 'turn-1',
      inputId: 'input-1',
      userMessageSeq: 1,
      userMessageSeqs: [1],
      workDepth: 0,
      callerPermissionMode: 'default',
      causalPermissionAuthority: {
        kind: 'admittedSessionInputV1',
        admittedPermissionCeiling: 'default',
      },
      agentStartCaller: {
        kind: 'session',
        sessionId: s1.id,
        starterDepth: 0,
        turnDepth: 0,
      },
    };
    const bridgeFor = (turn: Operation['witness']) => createActionToolExecutorBridge({
      surface: 'agent',
      executor: {
        execute: (actionId, input) =>
          execute(
            {
              kind: 'action.execute',
              requestId: crypto.randomUUID(),
              actionId,
              input,
              witness: turn,
            },
            { sessionId: s1.id, isCurrent: async () => true },
          ),
      },
    });
    const callIn = (turn: Operation['witness'], actionId: string, input: Record<string, unknown>) =>
      runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
        bridgeFor(turn).executeActionByToolName(
          'action_execute',
          { actionId, input },
          s1.id,
        ),
      );
    const call = (actionId: string, input: Record<string, unknown>) => callIn(witness, actionId, input);
    /** The same Session's turn, for the message of the Account named here. */
    const callForPerson = (accountId: string, actionId: string, input: Record<string, unknown>) => callIn({ ...witness,
      actionRequestAttributionV1: { requestRef: 'input-1', requester: { serverId: homeId, accountId },
        persona: { serverId: homeId, sessionId: s1.id }, origin: null } }, actionId, input);
    const pending = (sessionId: string) =>
      db.sessionPendingMessage.findMany({
        where: { sessionId },
        orderBy: { createdAt: 'asc' },
      });
    return {
      account,
      m1,
      m2,
      s1,
      s2,
      foreign,
      // The signing Machine replays its last admitted root at another receiver.
      replayAdmissionAt: (sessionId: string, targetMachineId: string) => {
        if (!lastAdmission) throw new Error('No admission was sent');
        const [request, options] = lastAdmission;
        return machineClient.enqueueSessionPendingByMachine(
          { ...request, sessionId, targetMachineId, localId: crypto.randomUUID() },
          options,
        );
      },
      foreignMachine,
      /** The other person's Agent takes the message and answers it, before its sender hears that it arrived. */
      answerForeignMessages: (text: string) => { onForeignMessage = async () => {
        await inTx(async tx => {
          // The stored message with the reply custody that Home admitted; only the other person's runner is replaced.
          const { localId, content, replyProgress, inputAdmissionReceipt, authorAccountId } = await tx.sessionPendingMessage.findFirstOrThrow({ where: { sessionId: foreign.id } });
          await tx.sessionPendingMessage.deleteMany({ where: { sessionId: foreign.id } });
          const { seq: inputSeq } = await tx.session.update({ where: { id: foreign.id }, data: { seq: { increment: 1 } }, select: { seq: true } });
          await tx.sessionMessage.create({ data: { sessionId: foreign.id, localId, seq: inputSeq, messageRole: 'user', content: content!, authorAccountId,
            replyProgress: replyProgress!, replyDisposition: (replyProgress as { disposition: string }).disposition, inputAdmissionReceipt: inputAdmissionReceipt! } });
          const { seq } = await tx.session.update({ where: { id: foreign.id }, data: { seq: { increment: 1 } }, select: { seq: true } });
          await tx.sessionMessage.create({ data: { sessionId: foreign.id, seq, messageRole: 'agent',
            content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text } } } } });
          const turnId = crypto.randomUUID(), now = BigInt(Date.now());
          const transcriptAnchorsJson = JSON.stringify({ userMessageSeqs: [inputSeq], startUserMessageSeq: inputSeq,
            endSeqInclusive: seq, finalAssistantMessageSeq: seq });
          await tx.sessionTurn.create({ data: { sessionId: foreign.id, turnId, status: 'completed', startedAt: now, updatedAt: now,
            terminalAt: now, transcriptAnchorsJson } });
          await projectSessionInputRepliesFromTurnInTx(tx, { sessionId: foreign.id, turnId, status: 'completed', transcriptAnchorsJson });
        });
      }; },
      call,
      callForPerson,
      pending,
      requests,
      admissions,
      mints,
      mintedMachines,
      createSession: async (machine: Awaited<ReturnType<typeof createMachine>>) => {
        const session = await createSession(account.id, machine);
        hosts.set(session.id, machine.id);
        return session;
      },
      /**
       * Home's Socket.IO RPC router, with m2's daemon as a registered receiver. Token
       * authentication and the physical runner exit are the substituted boundaries;
       * the m1 client, Home's relay admission and m2's Machine RPC owner are real.
       */
      connectHomeMachineRpc: async () => {
        const presence = createSessionPublisherPresence();
        const io = new Server(app.server, { path: '/v1/updates/', serveClient: false });
        io.use(async (socket, next) => {
          const handshake = socket.handshake.auth as Record<string, unknown>;
          const verified = typeof handshake.token === 'string' ? await auth.verifyTokenForRoute(handshake.token) : null;
          if (!verified) return next(new Error('invalid-token'));
          const clientType = handshake.clientType === 'machine-scoped' ? 'machine-scoped' : 'user-scoped';
          Object.assign(socket.data, {
            userId: verified.userId, clientType, authTokenKind: verified.authTokenKind,
            authAuthority: verified.authority, authTokenAuthenticationEvidence: verified.authenticationEvidence,
            signedCredential: { accountId: verified.userId, tokenEpoch: verified.tokenEpoch, signInId: verified.signIn?.id,
              legacySignIn: verified.legacySignIn, ...(verified.terminalCredential ? { terminal: { extras: verified.extras } } : {}) },
            signIn: verified.signIn,
            // As Home's socket handshake does: the Machine this sign-in belongs to.
            authMachineId: verified.terminalCredential?.machineId ?? verified.signIn?.machineId,
            // m2's installation proof is verified at its handshake (not under test here).
            ...(clientType === 'machine-scoped' ? { machineId: handshake.machineId, verifiedMachineInstallationId: m2.installationId } : {}),
          });
          qualifyCurrentAccountStoredContentSocket(socket);
          registerSocketRpcHandlers({ userId: verified.userId, socket, io, sessionPublisherPresence: presence });
          next();
        });
        const physicalStops: string[] = [];
        const launches: unknown[] = [];
        const received: RpcRequest[] = [];
        const responses: unknown[] = [];
        const m2Identity = identityOf(m2);
        // m2 is configured for this Home, as an installed daemon is.
        const m2Daemon = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => installedIdentity.run(m2Identity, () => {
          const client = new ApiMachineClient(token, {
            id: m2.id, encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
          }, undefined, { resolveCurrentServerIdentityId: () => homeId });
          const registration = client.setRPCHandlers({
            // The runner process launch is the physical boundary below m2's spawn owner.
            spawnSession: async (options: { existingSessionId?: string }) => {
              launches.push(options);
              return { type: 'success' as const, sessionId: options.existingSessionId ?? 'launched' };
            },
            // The runner process exit is the physical boundary below m2's Stop owner.
            stopSession: async (sessionId: string) => { physicalStops.push(sessionId); return { status: 'stopped' as const }; },
            requestShutdown() {},
          });
          return { client, registration };
        }));
        const manager: unknown = Reflect.get(m2Daemon.client, 'rpcHandlerManager');
        if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing m2 Machine RPC manager');
        // The installed daemon provides its Sessions role family (spawn and resume) the same way.
        installedIdentity.run(m2Identity, () => registerMachineSessionRpcHandlers({
          rpcHandlerManager: manager, ...m2Daemon.registration.sessionsRoleFamily }));
        const receiver = connectSocket(serverHttpBaseUrl, { path: '/v1/updates/', transports: ['websocket'],
          autoConnect: false, reconnection: false, auth: {
            ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            token, clientType: 'machine-scoped', machineId: m2.id } });
        // Registration traffic, reported if m2's methods never register.
        const registrationEvents: string[] = [];
        receiver.onAny((event: string, payload: unknown) => {
          if (event !== SOCKET_RPC_EVENTS.REQUEST) registrationEvents.push(`in:${event}:${JSON.stringify(payload)?.slice(0, 200)}`);
        });
        receiver.onAnyOutgoing((event: string, payload: unknown) => {
          registrationEvents.push(`out:${event}:${JSON.stringify(payload)?.slice(0, 200)}`);
        });
        receiver.on(SOCKET_RPC_EVENTS.REQUEST, (request: RpcRequest, acknowledge: (result: unknown) => void) => {
          received.push(request);
          void installedIdentity.run(m2Identity, () => manager.handleRequest(request, undefined, 'authenticated_home_socket'))
            .then((result) => { responses.push({ method: request.method, result }); acknowledge(result); });
        });
        await new Promise<void>((resolve, reject) => {
          receiver.once('connect', () => resolve());
          receiver.once('connect_error', reject);
          receiver.connect();
        });
        installedIdentity.run(m2Identity, () => manager.onSocketConnect(receiver));
        // The manager prefixes m2's id itself.
        const registered = await manager.waitForRegisteredHandlers(
          [RPC_METHODS.STOP_SESSION, RPC_METHODS.SPAWN_HAPPY_SESSION, RPC_METHODS.BASH], { timeoutMs: 5_000 });
        if (registered.status !== 'ready') {
          throw new Error(`m2 Stop did not register: ${JSON.stringify({ registered, registrationEvents: registrationEvents.slice(0, 40) })}`);
        }
        // Each Machine publishes the runner of each of its Sessions on a live Session
        // socket: Home admits the calling Session's runner as the Action source and
        // retires m2's runner on a proven Stop.
        const runnerConnections = new Map<string, (socket: Socket) => void>();
        io.on('connection', (socket) => {
          const runnerSessionId = (socket.handshake.auth as Record<string, unknown>).runnerSessionId;
          if (typeof runnerSessionId === 'string') runnerConnections.get(runnerSessionId)?.(socket);
        });
        const runners: ReturnType<typeof connectSocket>[] = [];
        const publish = async (sessionId: string, machineId = m2.id) => {
          const connected = new Promise<Socket>((resolve) => runnerConnections.set(sessionId, resolve));
          const runner = connectSocket(serverHttpBaseUrl, { path: '/v1/updates/', transports: ['websocket'],
            autoConnect: false, reconnection: false, auth: {
              ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
              token, runnerSessionId: sessionId } });
          runners.push(runner);
          runner.connect();
          const socket = await connected;
          await socket.join(getAccountSessionSocketRoom(account.id, sessionId));
          const published = await presence.registerPublisher({ socket,
            binding: { accountId: account.id, machineId, sessionId },
            completeActivitySnapshot: { state: 'active', activeCount: 1 } });
          if (published.status !== 'registered') throw new Error('The runner publisher did not register');
        };
        return {
          physicalStops,
          launches,
          received,
          responses,
          publish,
          close: async () => {
            manager.onSocketDisconnect();
            receiver.disconnect();
            for (const runner of runners) runner.disconnect();
            await m2Daemon.client.shutdown();
            io.disconnectSockets(true);
            io.engine.close();
          },
        };
      },
      /**
       * An Agent on m1 that runs commands through the Happier CLI or external MCP spends
       * m1's own sign-in, as the installed CLI does. Nothing below Home or m2 is replaced.
       */
      connectMachineCommandCaller: async () => {
        const signedIn = await auth.createToken(account.id, undefined, {
          signIn: 'new', kind: 'terminal', authority: 'account_automation',
        });
        await db.machine.update({ where: { id: m1.id },
          data: { signInId: (await auth.verifyToken(signedIn))?.signIn?.id } });
        const executor = createCliActionExecutorFromCredentials({
          credentials: { token: signedIn, encryption: null },
          machineId: m1.id, serverId, serverApiUrl: serverHttpBaseUrl, serverIdentityId: homeId,
          actionsSettingsProvider: createActionSettingsProvider({ accountSettings: AccountSettingsSchema.parse({
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'machines.command.run': ['mcp'] } },
          }) }),
          pluginActionExecutionOwner: 'current_process',
        });
        return (machineId: string, directory: string, command: string) =>
          runWithServerHttpBaseUrl(serverHttpBaseUrl, () => executor.execute('machines.command.run', { command }, {
            surface: 'mcp', authority: 'account_automation', serverId, actionRequestId: crypto.randomUUID(),
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
          }));
      },
      /** The Asks this Home holds, and the owner's own signed-in decision about one, as their App sends it. */
      connectOwnerApprovals: async () => {
        const signedIn = { token: await auth.createToken(account.id, undefined, {
          signIn: 'new', kind: 'account', authority: 'present_user' }), encryption: null };
        const store = createCliApprovalsArtifactStore({ credentials: signedIn, credentialsServerId: serverId, serverHttpBaseUrl });
        const executor = createCliActionExecutorFromCredentials({ credentials: signedIn, machineId: m1.id, serverId,
          serverApiUrl: serverHttpBaseUrl, serverIdentityId: homeId, pluginActionExecutionOwner: 'current_process',
          externalActionMachineRequestPrivateKey: m1.keys.secretKey, externalActionMachineInstallationId: m1.installationId,
          actionsSettingsProvider: createActionSettingsProvider({ accountSettings: AccountSettingsSchema.parse({}) }) });
        return {
          list: async () => (await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsList({ serverId }))).items,
          read: (artifactId: string) => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsGet({ artifactId, serverId })),
          approve: (artifactId: string) => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => executor.execute('approval.request.decide',
            { artifactId, decision: 'approve' }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
              serverId, serverIdentityId: homeId, runtimeAccountId: account.id })),
        };
      },
      setMachineReach: (rule: MachineReachV1) =>
        db.machine.update({ where: { id: m1.id }, data: { driveReach: rule } }),
      close: async () => {
        vi.restoreAllMocks();
        await app.close();
      },
    };
  }

  it('delivers an expression-only message and refuses out-of-reach and other-Account receivers', async () => {
    const f = await journey();
    try {
      const expressions = [
        { kind: 'pack_asset', packId: 'shipping', assetId: 'ship', version: '2', label: 'ship' },
        { kind: 'linked_gif', providerId: 'klipy', vendorId: 'ship', label: 'Ship it', attribution: 'KLIPY' },
      ] as const;
      const composerAttachments = expressions.map((value, index) => ({
        v: 1 as const, instanceId: crypto.randomUUID(), attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
        key: `expression:${index}`, value,
        presentation: { label: value.label, typeLabel: value.kind === 'pack_asset' ? 'Sticker' : 'GIF' },
      }));
      const sent = await f.call('session.message.send', {
        sessionId: f.s2.id,
        message: '',
        structuredInput: { v: 1, composerAttachments },
      });
      const diagnostics = JSON.stringify({
        sent,
        admissions: f.admissions,
        refused: f.requests.filter((request) => request.status >= 400),
      });
      expect(sent, diagnostics).toMatchObject({
        ok: true,
        result: { status: 'accepted' },
      });
      const stored = await f.pending(f.s2.id);
      expect(stored, diagnostics).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        inputAdmissionReceipt: { issuer: 'authenticatedMachine' },
        content: {
          t: 'plain',
          v: {
            role: 'user',
            content: { type: 'text', text: '' },
            meta: {
              happierInputRequestV1: {
                sourceSession: { sourceSessionId: f.s1.id, via: 'action' },
              },
            },
          },
        },
      });
      // Delivery: the receiver's publisher on m2 claims the input from Home, and
      // the receiver's own settlement owner admits the stored request and receipt.
      const presence = createSessionPublisherPresence();
      const binding = {
        accountId: f.account.id,
        machineId: f.m2.id,
        sessionId: f.s2.id,
      };
      const publisher = await presence.registerPublisher({
        socket: {},
        binding,
        completeActivitySnapshot: { state: 'idle', activeCount: 0 },
      });
      if (publisher.status !== 'registered')
        throw new Error('The receiver publisher did not register');
      const delivered = await materializeNextPendingMessage({
        actorUserId: f.account.id,
        sessionId: f.s2.id,
        publisherAuthority: {
          ...binding,
          committedFence: publisher.committedFence,
        },
        deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready',
        foregroundState: 'ready',
      });
      expect(delivered, JSON.stringify(delivered)).toMatchObject({
        ok: true,
        didMaterialize: true,
        message: {
          localId: stored[0]!.localId,
          content: {
            t: 'plain',
            v: {
              content: { type: 'text', text: '' },
              meta: { [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: { v: 1, composerAttachments } },
            },
          },
        },
      });
      const request = readSessionInputRequestV1(
        (stored[0]!.content as unknown as { v: { meta: unknown } }).v.meta,
        'stored',
      );
      if (!request) throw new Error('The stored input lost its request');
      expect(
        settleSessionInputRequestV1({
          request,
          currentSessionPermissionCeiling: 'default',
          inputAdmissionReceipt: stored[0]!.inputAdmissionReceipt,
        }),
      ).toMatchObject({
        sourceSession: { sourceSessionId: f.s1.id },
        permission: { admittedPermissionCeiling: 'default' },
      });

      // Every read of the receiver spends the original signed root, never the daemon's bearer.
      const receiverReads = f.requests.filter((request) =>
        request.path.startsWith(`/v2/sessions/${f.s2.id}`),
      );
      expect(receiverReads.length).toBeGreaterThan(0);
      expect(
        receiverReads.every(
          (request) => request.signed && request.status === 200,
        ),
        JSON.stringify(receiverReads),
      ).toBe(true);

      // Another Account's Session is never an Agent receiver: Home refuses its
      // signed read, so no admission event is sent for it.
      const admittedBeforeForeign = f.admissions.length;
      const foreign = await f.call('session.message.send', {
        sessionId: f.foreign.id,
        message: '',
        structuredInput: { v: 1, composerAttachments },
      });
      expect(foreign).toMatchObject({
        ok: false,
        errorCode: 'action_forbidden',
        failureCause: { phase: 'home.authorization.original_target', errorCode: 'action_forbidden', httpStatus: 401 },
      });
      expect(f.admissions).toHaveLength(admittedBeforeForeign);
      // A signing Machine that skips those reads is refused by the same
      // original-target owner, and its typed refusal reaches the caller.
      expect(
        await f.replayAdmissionAt(f.foreign.id, f.foreignMachine.id),
      ).toEqual({
        status: 'rejected',
        code: 'session_input_unauthorized',
        failureCause: {
          phase: 'home.authorization.original_target',
          errorClass: 'Error',
          errorCode: 'action_forbidden',
          httpStatus: null,
        },
      });
      expect(await f.pending(f.foreign.id)).toEqual([]);

      // "This machine": Home refuses the signed request before it reaches Pending.
      await f.setMachineReach({ kind: 'own_machine' });
      const admitted = f.admissions.length;
      const pendingBeforeRefusal = await f.pending(f.s2.id);
      const outOfReach = await f.call('session.message.send', {
        sessionId: f.s2.id,
        message: 'Out of reach',
      });
      expect(outOfReach, JSON.stringify(outOfReach)).toMatchObject({
        ok: false,
        errorCode: 'machine_reach_denied',
        details: { rule: { kind: 'own_machine' } },
        failureCause: { phase: 'session.authorization.mint', errorCode: 'machine_reach_denied', httpStatus: 403 },
      });
      expect(f.admissions).toHaveLength(admitted);
      expect(await f.pending(f.s2.id)).toEqual(pendingBeforeRefusal);
    } finally {
      await f.close();
    }
  }, 300_000);
  it('stops a same-Account Session on another Machine through Home and that Machine, and never another Account\'s Session', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'agent-cross-machine-stop-' }, async () => {
      const f = await journey();
      const rpc = await f.connectHomeMachineRpc();
      try {
        // S1's Agent spawned S2, so S1 leads it: Stop acts only inside that led subtree.
        await db.sessionFollowEdge.create({ data: {
          sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: f.s2.id }),
          sourceSessionId: f.s2.id, destinationSessionId: f.s1.id, relation: 'manager', managerSourceSessionId: f.s2.id,
          policyJson: JSON.stringify({ preset: 'important' }),
        } });
        await rpc.publish(f.s1.id, f.m1.id);
        await rpc.publish(f.s2.id);
        const stopped = await f.call('session.stop', { sessionId: f.s2.id });
        const diagnostics = () => JSON.stringify({
          stopped,
          minted: f.mintedMachines,
          received: rpc.received.map((request) => request.method),
          responses: rpc.responses,
          refused: f.requests.filter((request) => request.status >= 400),
        });
        expect(stopped, diagnostics()).toMatchObject({
          ok: true,
          result: { sessionId: f.s2.id, stopped: true },
        });
        // Home minted m2's root with m1's Session as source. m1's Stop owner recorded the
        // hold and sent m2 its native Stop, which Home and m2's Stop owner admitted.
        expect(f.mintedMachines.at(-1)).toBe(f.m2.id);
        expect(rpc.received.map((request) => request.method)).toEqual([
          `${f.m2.id}:${RPC_METHODS.STOP_SESSION}`,
        ]);
        expect(rpc.physicalStops).toEqual([f.s2.id]);
        expect(
          (await db.session.findUniqueOrThrow({ where: { id: f.s2.id } })).active,
        ).toBe(false);

        // An Agent acts on what its person can view: a same-Account Session on m2 outside
        // the led subtree stops too, and Stop stays outside the Machine limit. Another
        // Account's Session is refused: no Machine RPC, no hold, still running.
        const unled = await f.createSession(f.m2);
        await rpc.publish(unled.id);
        const unledStop = await f.call('session.stop', { sessionId: unled.id });
        expect(unledStop, JSON.stringify(unledStop)).toMatchObject({ ok: true, result: { sessionId: unled.id, stopped: true } });
        expect(rpc.physicalStops).toEqual([f.s2.id, unled.id]);
        const delivered = rpc.received.length;
        const before = await db.session.findUniqueOrThrow({ where: { id: f.foreign.id } });
        const refused = await f.call('session.stop', { sessionId: f.foreign.id }).catch((error: unknown) => error);
        expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false });
        expect(rpc.received).toHaveLength(delivered);
        expect(rpc.physicalStops).toEqual([f.s2.id, unled.id]);
        const after = await db.session.findUniqueOrThrow({ where: { id: f.foreign.id } });
        expect(after.active).toBe(true);
        expect({ metadata: after.metadata, ownerMetadata: after.ownerMetadata, version: after.metadataVersion })
          .toEqual({ metadata: before.metadata, ownerMetadata: before.ownerMetadata, version: before.metadataVersion });

        // The Stop's hold names S1 as its managing author, not a person (#1060 QA8 row 3).
        // Only a person's send crosses a hold (docs/pending-delivery.md): S1's send stays
        // held with that cause and names the Resume that S1, as S2's manager, may run.
        const heldRow = await db.session.findUniqueOrThrow({ where: { id: f.s2.id } });
        const storedText = [heldRow.metadata, heldRow.ownerMetadata].flatMap((value) => {
          const raw = typeof value === 'string' ? value : JSON.stringify(value);
          return [raw, Buffer.from(raw, 'base64').toString('utf8')];
        }).join('\n');
        expect(storedText, storedText.slice(0, 2_000)).toContain(`"managerSessionId":"${f.s1.id}"`);
        const held = await f.call('session.message.send', {
          sessionId: f.s2.id,
          message: 'Continue after Stop',
        });
        expect(held, JSON.stringify(held)).toMatchObject({ ok: true, result: {
          status: 'held',
          failureCause: { errorCode: 'held_by_manager' },
          recovery: { actionId: 'session.open', input: { sessionId: f.s2.id, intent: 'resume' } },
        } });

        // Resume is a Machine drive. S1's daemon routes it to m2, the Session's own
        // Machine, and Home's reach decision for m1's drives (unlike Stop's) applies:
        // out of reach, Home refuses m2's root and m2 receives nothing.
        await db.machine.update({ where: { id: f.m1.id }, data: { driveReach: { kind: 'own_machine' } as never } });
        const mintedBeforeOpen = f.mintedMachines.length;
        const outOfReach = await f.call('session.open', { sessionId: f.s2.id, intent: 'resume' });
        expect(outOfReach, JSON.stringify(outOfReach)).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
        expect(f.mintedMachines.slice(mintedBeforeOpen)).toEqual([f.m2.id]);
        expect(rpc.received.map((request) => request.method)).toEqual([`${f.m2.id}:${RPC_METHODS.STOP_SESSION}`,
          `${f.m2.id}:${RPC_METHODS.STOP_SESSION}`]);
        // In reach, Home mints m2's root with S1's Session as source. m1 then forwards that
        // root to m2 through Home's relay; this harness runs neither the relay nor m2's
        // launch admission, which the live replay covers.
        await db.machine.update({ where: { id: f.m1.id }, data: { driveReach: null as never } });
        await f.call('session.open', { sessionId: f.s2.id, intent: 'resume' });
        // The same for a Session of this person that S1 doesn't lead.
        await f.call('session.open', { sessionId: unled.id, intent: 'resume' });
        expect(f.mintedMachines.slice(mintedBeforeOpen)).toEqual([f.m2.id, f.m2.id, f.m2.id]);
        expect(f.requests.filter((request) => request.path === '/v1/actions/session.open/execution-authorization')
          .map((request) => request.status)).toEqual([403, 200, 200]);
      } finally {
        await rpc.close();
        await f.close();
      }
    });
  }, 300_000);
  it('keeps a guest\u2019s turn on the Session\u2019s own Machine while the owner\u2019s turn drives another one', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'agent-cross-machine-guest-' }, async () => {
      const f = await journey();
      const rpc = await f.connectHomeMachineRpc();
      try {
        await f.setMachineReach({ kind: 'any' });
        const write = (accountId: string) => f.callForPerson(accountId, 'machines.terminal.write', {
          machineId: f.m2.id, serverId: 'cross-machine-profile', terminalId: 'terminal-1', event: { t: 'text', text: 'pwd' } });
        const refused = await write(f.foreign.accountId);
        expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
        // Nor a managed Machine, whose computer only the Home knows.
        const exec = (accountId: string) => f.callForPerson(accountId, 'machines.managed.exec', {
          homeId: 'cross-machine-profile', managedId: 'managed-1', argv: ['id'] });
        const managed = await exec(f.foreign.accountId);
        expect(managed, JSON.stringify(managed)).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
        // Nor does it read there.
        const searched = await f.callForPerson(f.foreign.accountId, 'workspace.files.search', {
          machineId: f.m2.id, rootPath: '/home/owner/project', query: 'lantern' });
        expect(searched, JSON.stringify(searched)).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
        expect(f.mintedMachines).toEqual([]);
        expect(rpc.received).toEqual([]);
        expect(await exec(f.account.id)).not.toMatchObject({ errorCode: 'machine_reach_denied' });

        const mintedBefore = f.mintedMachines.length;
        const owners = await write(f.account.id);
        // Home signs the owner's request for the other Machine.
        expect(f.mintedMachines.slice(mintedBefore), JSON.stringify(owners)).toEqual([f.m2.id]);
        expect(rpc.received.map(request => request.method.startsWith(`${f.m2.id}:`)), JSON.stringify({ owners,
          refused: f.requests.filter(request => request.status >= 400) })).toEqual([true]);
      } finally {
        await rpc.close();
        await f.close();
      }
    });
  }, 300_000);
  it('files no Ask for a guest\u2019s request on another Machine, because the owner\u2019s yes couldn\u2019t run it', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'agent-cross-machine-ask-' }, async () => {
      const f = await journey();
      const rpc = await f.connectHomeMachineRpc();
      try {
        await f.setMachineReach({ kind: 'any' });
        const owner = await f.connectOwnerApprovals();
        const actionArgs = { machineId: f.m2.id, serverId: 'cross-machine-profile', terminalId: 'terminal-1', event: { t: 'text', text: 'pwd' } };
        const ask = (accountId: string) => f.callForPerson(accountId, 'approval.request.create', {
          actionId: 'machines.terminal.write', actionArgs, summary: 'Type into the terminal', createdBy: { surface: 'agent' } });
        const refusal = { ok: false, errorCode: 'machine_reach_denied', error: OTHER_PERSON_MACHINE_REACH_ERROR_V1 };
        expect(await f.callForPerson(f.foreign.accountId, 'machines.terminal.write', actionArgs)).toMatchObject(refusal);
        const asked = await ask(f.foreign.accountId);
        expect(asked, JSON.stringify(asked)).toMatchObject(refusal);
        expect(await owner.list()).toEqual([]);

        // The owner's own request still waits for their yes, and the Home takes it.
        const own = await ask(f.account.id);
        const [waiting] = await owner.list();
        expect(waiting, JSON.stringify(own)).toMatchObject({ actionId: 'machines.terminal.write', status: 'open' });
        await owner.approve(waiting!.artifactId);
        expect(await owner.read(waiting!.artifactId)).not.toMatchObject({ status: 'open' });
        expect(rpc.received).toEqual([]);
      } finally {
        await rpc.close();
        await f.close();
      }
    });
  }, 300_000);
  it.each([['edit', true], ['view', false]] as const)('writes to another person’s Session shared with the requester at %s: %s', async (accessLevel, delivered) => {
    await withConfiguredDaemonTestHome({ prefix: 'agent-shared-receiver-' }, async () => {
      const f = await journey();
      try {
        await f.setMachineReach({ kind: 'any' });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.foreign.id,
          accountId: f.account.id, createdByAccountId: f.foreign.accountId, accessLevel } });
        const sent = await f.call('session.message.send', { sessionId: f.foreign.id, message: 'On which day is the shop closed?' });
        const diagnostics = JSON.stringify({ sent, refused: f.requests.filter((request) => request.status >= 400) });
        const stored = await f.pending(f.foreign.id);
        if (delivered) {
          expect(sent, diagnostics).toMatchObject({ ok: true, result: { status: 'accepted' } });
          expect(stored).toHaveLength(1);
          // It is the sender's own message, so the Turn it starts is another person's in the receiving Session.
          expect(stored[0]).toMatchObject({ authorAccountId: f.account.id, inputAdmissionReceipt: {
            issuer: 'authenticatedAccount', actorAccountId: f.account.id, sessionRelationship: 'sharedEditor' } });
          expect(stored[0]!.inputAdmissionReceipt).not.toHaveProperty('verifiedPresentUser');
          // Somebody else's message in the sender's Session doesn't use the sender's right.
          const steering = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
          expect(await f.callForPerson(steering.id, 'session.message.send', { sessionId: f.foreign.id, message: 'Open on Sunday.' }))
            .toMatchObject({ ok: false, errorCode: 'permission_denied' });
          expect(await f.pending(f.foreign.id)).toHaveLength(1);
        } else {
          const viewOnly = { ok: true, result: { status: 'rejected', code: 'session_access_forbidden',
            failureCause: { phase: 'session.message.send', nativeErrorReason: 'session_shared_view_only', httpStatus: null } } };
          expect(sent, diagnostics).toMatchObject(viewOnly);
          expect(await f.call('session.message.send', { sessionId: f.foreign.id, message: 'When?', reply: 'wait', timeoutSeconds: 5 }))
            .toMatchObject(viewOnly);
          expect(await f.pending(f.foreign.id)).toEqual([]);
        }
        // Being allowed to write is not being allowed to stop somebody else's Session.
        const before = await db.session.findUniqueOrThrow({ where: { id: f.foreign.id } });
        await f.call('session.stop', { sessionId: f.foreign.id }).catch((error: unknown) => error);
        const after = await db.session.findUniqueOrThrow({ where: { id: f.foreign.id } });
        expect({ active: after.active, archivedAt: after.archivedAt }).toEqual({ active: before.active, archivedAt: before.archivedAt });
      } finally {
        await f.close();
      }
    });
  }, 300_000);
  it.each([true, false])('reads the answer of another person’s Session that the requester may steer (running: %s)', async (running) => {
    await withConfiguredDaemonTestHome({ prefix: 'agent-shared-ask-' }, async () => {
      const f = await journey();
      try {
        await f.setMachineReach({ kind: 'any' });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.foreign.id,
          accountId: f.account.id, createdByAccountId: f.foreign.accountId, accessLevel: 'edit' } });
        await db.session.update({ where: { id: f.foreign.id }, data: { active: running } });
        const ask = (reply: 'wait' | 'return') => ({ sessionId: f.foreign.id, message: 'On which day is the shop closed?', reply,
          ...(reply === 'wait' ? { timeoutSeconds: 20 } : {}) });
        const diagnostics = (answer: unknown) => JSON.stringify({ answer, requests: f.requests.filter((request) => !request.path.startsWith("/v1/updates")).slice(-12) });
        // A later answer would have to name the asking Session.
        const later = await f.call('session.message.send', ask('return'));
        expect(later, diagnostics(later)).toMatchObject({ ok: false, errorCode: 'session_reply_return_unavailable' });
        // Somebody else's message in the sender's Session doesn't use the sender's right.
        const steering = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        expect(await f.callForPerson(steering.id, 'session.message.send', ask('wait'))).toMatchObject({ ok: false, errorCode: 'permission_denied' });
        expect(await f.pending(f.foreign.id)).toEqual([]);

        f.answerForeignMessages('On Monday');
        const answer = await f.call('session.message.send', ask('wait'));
        expect(answer, diagnostics(answer)).toMatchObject({ ok: true, result: { status: 'replied', outcome: { kind: 'answer', text: 'On Monday' } } });
        const asked = await db.sessionMessage.findFirstOrThrow({ where: { sessionId: f.foreign.id, messageRole: 'user' } });
        // The person's own message, and an Agent never counts as a person who was there.
        expect(asked).toMatchObject({ inputAdmissionReceipt: { issuer: 'authenticatedAccount', actorAccountId: f.account.id,
          sessionRelationship: 'sharedEditor' }, replyProgress: { mode: 'wait', disposition: 'inline' } });
        expect(asked.inputAdmissionReceipt).not.toHaveProperty('verifiedPresentUser');
        expect(asked.replyProgress).not.toHaveProperty('humanOrigin');
        expect(asked.replyProgress).not.toHaveProperty('sourceSession');
      } finally {
        await f.close();
      }
    });
  }, 300_000);
  it('runs a command on another Machine only while the caller Machine may drive it', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'agent-cross-machine-command-' }, async () => {
      const f = await journey();
      const rpc = await f.connectHomeMachineRpc();
      const directory = await realpath(await mkdtemp(join(tmpdir(), 'agent-cross-machine-command-')));
      try {
        const run = await f.connectMachineCommandCaller();
        await f.setMachineReach({ kind: 'any' });
        const allowed = await run(f.m2.id, directory, 'printf ran > allowed');
        expect(allowed, JSON.stringify({ allowed, responses: rpc.responses,
          refused: f.requests.filter((request) => request.status >= 400) })).toMatchObject({ ok: true, result: { exitCode: 0 } });
        expect(existsSync(join(directory, 'allowed'))).toBe(true);
        expect(rpc.received.map((request) => request.method)).toEqual([`${f.m2.id}:${RPC_METHODS.BASH}`]);

        await f.setMachineReach({ kind: 'own_machine' });
        const refused = await run(f.m2.id, directory, 'printf ran > refused');
        expect(existsSync(join(directory, 'refused')), JSON.stringify(refused)).toBe(false);
        expect(refused).toMatchObject({ ok: false, errorCode: 'machine_reach_denied' });
        expect(rpc.received).toHaveLength(1);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await rpc.close();
        await f.close();
      }
    });
  }, 300_000);
});
