import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import {
  AccountSettingsSchema,
  decodeBase64,
  encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import type { MachineReachV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { readSessionInputRequestV1, settleSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { materializeNextPendingMessage } from '@/app/session/pending/materializeNextPendingMessage';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import {
  createAuthenticatedFakeSocket,
  createSocketRoomDiscoveryHarness,
  getSocketHandler,
} from '@/app/api/testkit/socketHarness';
import { qualifyCurrentAccountStoredContentSocket } from '@/app/api/testkit/accountStoredContentCompatibility';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerAccountSettingsRoutes } from '../account/registerAccountSettingsRoutes';
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { registerAutomationActionIndexRoutes } from '../automations/registerAutomationActionIndexRoutes';
import { featuresRoutes } from '../features/featuresRoutes';
import { machinesRoutes } from '../machines/machinesRoutes';
import { sessionRoutes } from '../session/sessionRoutes';
import { ApiMachineClient } from '../../../../../../cli/src/api/apiMachine';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { prepareExternalActionRequesterAccountAuthorization } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { createActionToolExecutorBridge } from '../../../../../../cli/src/agent/tools/happierTools/createActionToolExecutorBridge';
import type { AgentRuntimeDaemonServiceRequestV1 } from '../../../../../../cli/src/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createDaemonSessionAccountActionExecutor } from '../../../../../../cli/src/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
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
    sessionRoutes(app);
    featuresRoutes(app);
    const requests: {
      method: string;
      path: string;
      status: number;
      signed: boolean;
    }[] = [];
    app.addHook('onResponse', async (request, reply) => {
      requests.push({
        method: request.method,
        path: request.url,
        status: reply.statusCode,
        signed:
          typeof request.headers[
            EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER
          ] === 'string',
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
    vi.spyOn(
      installationStore,
      'readInstallationIdentityIfExistsSync',
    ).mockReturnValue({
      version: 1,
      installationId: m1.installationId,
      createdAt: 1,
      publicKey: Buffer.from(m1.keys.publicKey).toString('base64url'),
      privateKey: Buffer.from(m1.keys.secretKey).toString('base64url'),
    });

    const serverId = 'cross-machine-profile';
    const target = { kind: 'machine' as const, machineId: m1.id };
    let machineReach: MachineReachV1 = { kind: 'any' };
    const mints: string[] = [];
    let lastAdmission:
      | Parameters<ApiMachineClient['enqueueSessionPendingByMachine']>
      | undefined;
    const execute = createDaemonSessionAccountActionExecutor({
      serverId,
      serverHttpBaseUrl,
      token,
      credentials,
      machineId: m1.id,
      // Session-placed Actions are minted for the caller's own Machine; the executor resolves the receiver.
      prepareExternalActionAuthorization: async (admission) => {
        mints.push(admission.operation.actionId);
        const authorization =
          await prepareExternalActionRequesterAccountAuthorization({
            actionId: admission.operation.actionId,
            input: admission.operation.input,
            requestId: admission.operation.requestId,
            target,
            machineId: m1.id,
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
        return authorization ? { authorization, target } : null;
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
              sessionAgentSpawnPolicyV1: { machineReach },
            }),
          }),
          pluginActionExecutionOwner: 'current_process',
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
    const bridge = createActionToolExecutorBridge({
      surface: 'agent',
      executor: {
        execute: (actionId, input) =>
          execute(
            {
              kind: 'action.execute',
              requestId: crypto.randomUUID(),
              actionId,
              input,
              witness,
            },
            { sessionId: s1.id, isCurrent: async () => true },
          ),
      },
    });
    const call = (actionId: string, input: Record<string, unknown>) =>
      runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
        bridge.executeActionByToolName(
          'action_execute',
          { actionId, input },
          s1.id,
        ),
      );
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
      call,
      pending,
      requests,
      admissions,
      mints,
      setMachineReach: (next: MachineReachV1) => {
        machineReach = next;
      },
      close: async () => {
        vi.restoreAllMocks();
        await app.close();
      },
    };
  }

  it('stores the message in the receiver Pending queue, and refuses out-of-reach and other-Account receivers', async () => {
    const f = await journey();
    try {
      const sent = await f.call('session.message.send', {
        sessionId: f.s2.id,
        message: 'Reply with exactly: DELIVERED',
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
            content: { type: 'text', text: 'Reply with exactly: DELIVERED' },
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
              content: { type: 'text', text: 'Reply with exactly: DELIVERED' },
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
      await expect(
        f.call('session.message.send', {
          sessionId: f.foreign.id,
          message: 'Cross-Account',
        }),
      ).rejects.toMatchObject({ code: 'action_forbidden' });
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

      // "This machine": the m1 daemon refuses before any admission reaches Home.
      f.setMachineReach({ kind: 'own_machine' });
      const admitted = f.admissions.length;
      const outOfReach = await f.call('session.message.send', {
        sessionId: f.s2.id,
        message: 'Out of reach',
      });
      expect(outOfReach, JSON.stringify(outOfReach)).toMatchObject({
        ok: false,
        errorCode: 'machine_reach_denied',
      });
      expect(JSON.stringify(outOfReach)).toContain(f.m2.id);
      expect(f.admissions).toHaveLength(admitted);
      expect(await f.pending(f.s2.id)).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 300_000);
});
