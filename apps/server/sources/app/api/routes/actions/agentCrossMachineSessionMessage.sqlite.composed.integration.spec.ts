import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createNativeAgentSessionPublications } from '@happier-dev/agent-session-host/nativeAgentSessionPublications';
import { createSessionTurnLifecycle } from '@happier-dev/agent-session-host/sessionTurnLifecycle';
import { readStoredSessionTurnAuthorityInput } from '@/app/session/turns/parseSessionTurnState';
import { resolveNativeSteerAuthority } from '@happier-dev/agent-session-host/nativeSessionInput';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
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
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1 } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import {
  AccountSettingsSchema,
  FeaturesResponseSchema,
  PendingMessageRequestedActionV1Schema,
  decodeBase64,
  encodeBase64,
  SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1,
  SessionPendingEnqueueByMachineResponseV1Schema,
  SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1,
  type SessionPendingEnqueueByMachineRequestV1,
  encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { deriveSessionInputActionRequestAttributionV1, OTHER_PERSON_MACHINE_REACH_ERROR_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { FILE_REVIEW_NOTE_KIND, formatFileReviewNoteV1 } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import { withParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { buildAccountStoredContentCompatibilitySocketAuthV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import type { MachineReachV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { projectSettledSessionInputMeta, readSessionInputAuthority, readSessionInputRequest, readSessionInputRequestV1, settleSessionInputRequest, settleSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { inTx, type Tx } from '@/storage/inTx';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { createSessionPublisherPresence, expireSessionPublisherCandidates } from '@/app/presence/sessionPublisherPresence';
import { projectSessionInputRepliesFromTurnInTx } from '@/app/session/messages/sessionMessageReply';
import { isOwnWorkAskedByColleagueInTx } from '@/app/session/messages/readAutonomousExchangeSourceRoot';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, SESSION_MESSAGE_PROVENANCE_META_KEY, withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { deriveSessionFollowInputLocalIdV1, SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { setSessionFollowSource, observePendingSessionFollowForDestinationInTx } from '@/app/session/follow/sessionFollowEdgeService';
import { readManagedSessionWorkInTx } from '@/app/session/awareness/sessionManagerProjection';
import { readWorkflowOperationProblemCopyV1 } from '@happier-dev/protocol/workflows/workflowCopyV1';
import { writeSessionWorkCapacityLimitV1ToMetadata } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { setSessionManager } from '@/app/session/follow/sessionManagerService';
import { materializeNextPendingMessage } from '@/app/session/pending/materializeNextPendingMessage';
import { readPendingCollectionRights, samePendingCollectionRights } from '@/app/session/pending/pendingSessionMessageCollection';
import { blockPendingDelivery, enqueuePendingMessage, resolveAcceptedPendingDelivery, updatePendingRequestedAction } from '@/app/session/pending/pendingMessageService';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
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
import { ApiSessionClient } from '../../../../../../cli/src/api/session/sessionClient';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '../../../../../../cli/src/api/clientCompatibility/cliClientCompatibility';
import { bootstrapAccountSettingsContext } from '../../../../../../cli/src/settings/accountSettings/bootstrapAccountSettingsContext';
import { createApiSessionSocketStub, resolveApiSessionSocketDefaultAck } from '../../../../../../cli/src/testkit/backends/apiSessionSocketHarness';
import { createPlainSessionFixture } from '../../../../../../cli/src/testkit/backends/sessionFixtures';
import { registerPermissionModeMessageQueueBinding } from '../../../../../../cli/src/agent/runtime/permissions/bindModeQueue';
import { createPermissionModeQueueState } from '../../../../../../cli/src/agent/runtime/createPermissionModeQueueState';
import { MessageQueue2 } from '../../../../../../cli/src/agent/runtime/modeMessageQueue';
import type { PermissionModeQueuedPrompt, PermissionModeQueuedPromptMode } from '../../../../../../cli/src/agent/runtime/permissions/queuedPrompt';
import { UserMessageSchema, type AgentState, type UserMessage } from '../../../../../../cli/src/api/types';
import { createTurnRequester, readTogetherOpeningLocalId } from '../../../../../../cli/src/agent/runtime/session/turn/turnRequester';
import { buildAcpAgentMessageEnvelope } from '../../../../../../cli/src/api/session/acpMessageEnvelope';
import { resolveAcpSessionMessageRole } from '../../../../../../cli/src/api/session/messageRole';
import { encryptWithDataKey } from '../../../../../../cli/src/api/encryption';
import { RpcHandlerManager } from '../../../../../../cli/src/api/rpc/RpcHandlerManager';
import { registerMachineSessionRpcHandlers } from '../../../../../../cli/src/api/machine/rpcHandlers.sessions';
import type { RpcRequest } from '../../../../../../cli/src/api/rpc/types';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { prepareExternalActionRequesterAccountAuthorizationResult } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { projectSessionActionIssuerRefusal } from '../../../../../../cli/src/api/externalActionIssuerRefusal';
import { createActionToolExecutorBridge } from '../../../../../../cli/src/agent/tools/happierTools/createActionToolExecutorBridge';
import type { AgentRuntimeDaemonServiceRequestV1 } from '../../../../../../cli/src/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createHappierMcpToolExecutor } from '../../../../../../cli/src/mcp/createHappierMcpServer';
import { projectRequesterAgentStartPolicyV1 } from '../../../../../../cli/src/daemon/sessionEncryption/requesterAgentStartPolicy';
import { createSessionAccountActionExecutor } from '../../../../../../cli/src/mcp/runtime/createSessionAccountActionExecutor';
import { createSessionDaemonAuthorityFixture } from '../../../../../../cli/src/mcp/runtime/sessionDaemonAuthority.testkit';
import { createDaemonSessionAccountActionExecutor } from '../../../../../../cli/src/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { readMachineSelectorIds } from '../../../../../../cli/src/daemon/externalActions/reconcileExternalActionTarget';
import * as installationStore from '../../../../../../cli/src/daemon/identity/store';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { sendSessionMessage } from '../../../../../../cli/src/session/services/sendSessionMessage';
import { createCliApprovalsArtifactStore } from '../../../../../../cli/src/session/actions/approvals/artifactStore';
import { createCliActionExecutorFromCredentials } from '../../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
import { createActionSettingsProvider } from '../../../../../../cli/src/settings/actionsSettingsProvider';
import { createSessionFollowOccurrenceDispatcher } from '../../../../../../cli/src/agent/runtime/session/follow/sessionFollowOccurrenceDispatcher.testkit';
import { createRequesterCurrentnessSocketHarness } from '../../../../../../cli/src/testkit/backends/requesterCurrentnessSocketHarness';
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
        HAPPIER_SQL_TELEMETRY: '1',
        HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
        HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: '1',
      },
    });
  }, 300_000);
  afterAll(async () => {
    await harness?.close();
  });

  const sourceTurnId = 'turn-1';
  const sourceInputId = 'input-1';

  async function journey(mode: 'plain' | 'e2ee' = 'plain', options?: {
    sameMachine: boolean;
    allowAgentSend: boolean;
    borrowedSource?: boolean;
    workLimit?: number;
  }) {
    const accountKeys = mode === 'e2ee' ? nacl.box.keyPair() : null;
    const account = await db.account.create({
      data: { publicKey: null, encryptionMode: mode, ...(accountKeys ? createSignedAccountContentBinding(accountKeys.publicKey) : {}) },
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
    const sessionKey = accountKeys ? nacl.randomBytes(32) : null;
    const encryptedAccountContent = (accountId: string) => accountId === account.id ? accountKeys : null;
    const createMachine = async (accountId: string, host: string) => {
      const keys = installationKeyPairFixture();
      const ownerKeys = encryptedAccountContent(accountId);
      const machineKey = ownerKeys ? nacl.randomBytes(32) : null;
      const metadata = {
        host,
        platform: 'linux',
        happyCliVersion: 'test',
        homeDir: `/home/${host}`,
        happyHomeDir: `/home/${host}/.happier`,
      } as const;
      const machine = await db.machine.create({
        data: {
          id: crypto.randomUUID(),
          accountId,
          active: true,
          lastActiveAt: new Date(),
          metadata: machineKey ? encodeBase64(encryptWithDataKey(metadata, machineKey)) : encodePlainMachineStoredContent(metadata),
          metadataVersion: 1,
          daemonStateVersion: 0,
          dataEncryptionKey: ownerKeys && machineKey
            ? new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey,
              recipientPublicKey: ownerKeys.publicKey, randomBytes: nacl.randomBytes }))
            : decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
          installationId: crypto.randomUUID(),
          installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
          operationProtocolCapabilities: {
            sessionInputAdmission: { protocolVersions: [1, 2] },
            requesterExecutionIsolation: { protocolVersions: [1] },
            sessionMessageReply: { protocolVersions: [1] },
          },
          operationProtocolCapabilitiesRevision: 1,
        },
      });
      return { ...machine, installationId: machine.installationId!, keys, machineKey };
    };
    const createSession = async (
      owner: string,
      machine: Awaited<ReturnType<typeof createMachine>>,
      encryptionKey: Uint8Array | null = null,
      workLimit?: number,
    ) => {
      const ownerKeys = encryptedAccountContent(owner);
      const encryptionMode = encryptionKey ? 'e2ee' : 'plain';
      const fields = buildSessionMetadataEnvelopeCreateFields({
        writePolicy: admitAccountWritePolicy({ mode: encryptionMode, accountScopedWriteV2At: null }),
        credentials: ownerKeys && encryptionKey ? { token, encryption: { type: 'dataKey', publicKey: ownerKeys.publicKey,
          machineKey: ownerKeys.secretKey } } : credentials,
        accountEncryptionMode: encryptionMode,
        ...(encryptionKey ? { storedContentMode: 'e2ee', encryptionKey, encryptionVariant: 'dataKey' } : { storedContentMode: 'plain' }),
        metadata: workLimit === undefined ? createTestMetadata({ machineId: machine.id })
          : writeSessionWorkCapacityLimitV1ToMetadata(createTestMetadata({ machineId: machine.id }), workLimit),
        agentState: null,
      });
      const session = await db.session.create({
        data: {
          accountId: owner,
          tag: crypto.randomUUID(),
          active: true,
          lastActiveAt: new Date(),
          encryptionMode,
          metadataLayoutVersion: fields.metadataLayoutVersion,
          metadata: fields.sharedMetadata.ciphertext,
          ownerMetadata: JSON.stringify(fields.ownerMetadata),
          agentState: fields.agentState,
        },
      });
      if (ownerKeys && encryptionKey) {
        await db.sessionDataKeyEnvelope.create({
          data: {
            sessionId: session.id,
            recipientAccountId: owner,
            encryptedDataKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
              purpose: 'session', suite: 'legacy', dataKey: encryptionKey, recipientPublicKey: ownerKeys.publicKey,
              randomBytes: nacl.randomBytes,
            })),
          },
        });
      }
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
    const m2 = options?.sameMachine ? m1 : await createMachine(account.id, 'm2');
    const foreignMachine = await createMachine(otherAccount.id, 'foreign');
    const sourceSessionKey = accountKeys ? nacl.randomBytes(32) : null;
    const s1 = await createSession(options?.borrowedSource ? otherAccount.id : account.id, m1, sourceSessionKey, options?.workLimit);
    if (options?.borrowedSource) {
      await db.machineGrant.create({ data: { principalKind: 'account', machineId: m1.id,
        accountId: otherAccount.id, accessLevel: 'view', createdByAccountId: account.id } });
    }
    const s2 = await createSession(account.id, m2, sessionKey);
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
    app.addHook('preHandler', async request => {
      const sessionId = request.headers['x-test-verified-session-origin'];
      const origin = sessionId === s1.id ? { session: s1, machine: m1 }
        : sessionId === foreign.id ? { session: foreign, machine: foreignMachine } : undefined;
      if (!origin) return;
      // Substitute the verified proof supplied at the network boundary. The
      // Account, Session, sharing grant, pending admission and claim are real.
      request.externalActionExecutionAuthorized = true;
      request.externalActionInputConstraints = { models: null, permissionModes: null };
      request.externalActionExecutionAuthorizationBinding = {
        accountId: origin.session.accountId,
        sessionActionOrigin: { caller: { sessionId: origin.session.id } },
        sessionActionSource: { machineId: origin.machine.id, installationId: origin.machine.installationId },
      } as never;
    });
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
    let onPendingAdmission: ((sessionId: string) => void) | undefined;
    app.addHook('onSend', async (request, reply, payload) => {
      if (reply.statusCode >= 400 && typeof payload === 'string') refusals.set(request, payload.slice(0, 300));
      if (request.method === 'POST' && request.url === `/v2/sessions/${foreign.id}/pending` && reply.statusCode < 300) await onForeignMessage?.();
      return payload;
    });
    app.addHook('onResponse', async (request, reply) => {
      const sessionId = request.url.match(/^\/v2\/sessions\/([^/?]+)\/pending$/u)?.[1];
      if (sessionId && request.method === 'POST' && reply.statusCode < 300) onPendingAdmission?.(sessionId);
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

    // Each installed Machine uses the production admission handler for its own socket.
    const createMachineAdmissionSocket = (machine: typeof m1) => {
      const connection = createAuthenticatedFakeSocket({
        nsp: { server: createSocketRoomDiscoveryHarness(async () => []) },
        data: {
          clientType: 'machine-scoped',
          machineId: machine.id,
          authAuthority: 'account_automation',
          [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId,
        },
      });
      qualifyCurrentAccountStoredContentSocket(connection);
      machineUpdateHandler(account.id, connection as unknown as Socket, {
        operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } },
        resolveCurrentSessionMachine,
      });
      return connection;
    };
    const socket = createMachineAdmissionSocket(m1);
    const reverseSocket = createMachineAdmissionSocket(m2);
    async function enqueueCollectionMachineInput(
      content: SessionPendingEnqueueByMachineRequestV1['content'],
      options?: { reverse?: true; localId?: string; reply?: SessionPendingEnqueueByMachineRequestV1['reply'] },
    ) {
      const receiving = options?.reverse ? { session: s1, machine: m1 } : { session: s2, machine: m2 };
      const localId = options?.localId ?? `plugin-input-v1:${crypto.randomUUID()}`;
      let response: unknown;
      await getSocketHandler(options?.reverse ? reverseSocket : socket, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1)({
        v: 1, sessionId: receiving.session.id, targetMachineId: receiving.machine.id, localId,
        content, usageTimingV1: null, requestedAction: { v: 1, kind: 'enqueue' },
        mayWait: true, ...(options?.reply ? { reply: options.reply } : {}),
      }, (value: unknown) => { response = value; });
      const result = SessionPendingEnqueueByMachineResponseV1Schema.parse(response).result;
      expect(result, JSON.stringify(result)).toMatchObject({ status: 'accepted' });
      return localId;
    }
    const admissions: unknown[] = [];
    const machineClient = new ApiMachineClient(token, {
      id: m1.id,
      ...(m1.machineKey ? { encryptionMode: 'e2ee' as const, encryptionKey: m1.machineKey, encryptionVariant: 'dataKey' as const }
        : { encryptionMode: 'plain' as const }),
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
      publicKey: Buffer.from(machine.keys.secretKey.slice(32)).toString('base64url'),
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
    const senderToken = options?.borrowedSource
      ? await auth.createToken(s1.accountId, undefined, { signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation' })
      : token;
    const senderCredentials = { token: senderToken, encryption: accountKeys
      ? { type: 'dataKey' as const, publicKey: accountKeys.publicKey, machineKey: accountKeys.secretKey } : null };
    let sourceReplyPublisher: ApiSessionClient | undefined;
    const execute = createDaemonSessionAccountActionExecutor({
      serverId,
      serverHttpBaseUrl,
      token: senderToken,
      credentials: senderCredentials,
      machineId: m1.id,
      ...(options?.borrowedSource ? { anotherAccountSession: true } : {}),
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
            accountId: s1.accountId,
            accountEncryptionMode: options?.borrowedSource ? 'plain' : mode,
            tokenEpochHint: options?.borrowedSource ? otherAccount.tokenEpoch : account.tokenEpoch,
            token: senderToken,
            ...(senderCredentials.encryption ? {
              credentials: senderCredentials,
              actionCrypto: { material: senderCredentials.encryption,
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }) },
            } : {}),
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
          credentials: senderCredentials,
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
              } }, approvalWaivedSurfaces: {
                'machines.terminal.write': ['agent'],
                ...(options?.allowAgentSend ? { 'session.message.send': ['agent'] } : {}),
              } },
            }),
          }),
          pluginActionExecutionOwner: 'current_process',
          ...(sourceReplyPublisher ? { sessionMessageReplyPublisher: sourceReplyPublisher } : {}),
          // The asking Session holds only the replies of its person's own Sessions.
          sessionActionRpcTransport: async () => { throw new Error('The asking Session holds no such reply'); },
          // As the installed daemon: its in-process transport reaches only m1.
          machineActionDirectTargetTransport: {
            machineId: m1.id,
            invoke: async (method) => {
              throw new Error(`m1 runs no local Machine RPC in this journey: ${method}`);
            },
          },
          machineAdmissionTransport: async (request, options) => {
            lastAdmission = [request, options];
            const result = await machineClient.enqueueSessionPendingByMachine(request, options);
            if (result.status === 'accepted') onPendingAdmission?.(request.sessionId);
            return result;
          },
        }),
    });
    const witness: Operation['witness'] = {
      turnId: sourceTurnId,
      inputId: sourceInputId,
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
    const bridgeFor = (turn: Operation['witness'], callerSessionId: string) => createActionToolExecutorBridge({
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
            { sessionId: callerSessionId, isCurrent: async () => true },
          ),
      },
    });
    const callIn = (turn: Operation['witness'], actionId: string, input: Record<string, unknown>, callerSessionId = s1.id) =>
      runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
        bridgeFor(turn, callerSessionId).executeActionByToolName(
          'action_execute',
          { actionId, input },
          callerSessionId,
        ),
      );
    const call = (actionId: string, input: Record<string, unknown>) => callIn(witness, actionId, input);
    /** The same Session's turn, for the message of the Account named here. */
    const callForPerson = (accountId: string, actionId: string, input: Record<string, unknown>) => callIn({ ...witness,
      actionRequestAttributionV1: { requestRef: 'input-1', requester: { serverId: homeId, accountId },
        persona: { serverId: homeId, sessionId: s1.id }, origin: null } }, actionId, input);
    const sendOwnerMessage = async (
      message: string, requestedAction?: Parameters<typeof sendSessionMessage>[0]['requestedAction'],
    ) => {
      const ownerCredentials = { token: await auth.createToken(account.id, undefined, {
        signIn: 'new', kind: 'account', authority: 'present_user',
      }), encryption: null, credentialProvenance: 'stored_session' as const };
      return runWithServerHttpBaseUrl(serverHttpBaseUrl, () => sendSessionMessage({
        credentials: ownerCredentials, idOrPrefix: s2.id, serverId, serverIdentityId: homeId,
        message, wait: false, timeoutMs: 5_000, requestedAction,
      }));
    };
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
      app,
      serverHttpBaseUrl,
      enqueueCollectionMachineInput,
      sourceDaemon: (beforeAction?: (operation: Operation) => Promise<void>) => createSessionDaemonAuthorityFixture({
        sessionId: s1.id,
        execute: async (operation, signal) => {
          await beforeAction?.(operation);
          return await execute(operation, { sessionId: s1.id, isCurrent: async () => true, signal });
        },
        agentStartPolicy: projectRequesterAgentStartPolicyV1(AccountSettingsSchema.parse({})),
      }),
      sourceHost: { credentials: senderCredentials, serverId, serverUrl: serverHttpBaseUrl },
      bindSourceReplyPublisher: (client: ApiSessionClient) => { sourceReplyPublisher = client; },
      firstActClientCrypto: (source: boolean) => ({
        encryption: senderCredentials.encryption,
        key: source ? sourceSessionKey : sessionKey,
      }),
      async enqueueEncryptedCollectionOriginal(options?: { reply?: SessionPendingEnqueueByMachineRequestV1['reply'] }) {
        if (!sessionKey) throw new Error('A ciphertext original needs the receiving Session data key');
        const host = buildTrustedHostSessionInputAdmissionV1('agent');
        const reply = options?.reply;
        const original = reply ? buildProtectedSessionInputTextRecordV1({
          text: 'Can you check this?', admission: { ...host, request: { ...host.request,
            replyIntent: { mode: reply.mode }, ...(reply.sourceSession ? { sourceSession: reply.sourceSession } : {}) } },
        }) : { role: 'user', content: { type: 'text', text: 'Encrypted peer report' } };
        const content = { t: 'encrypted', c: encodeBase64(encryptWithDataKey(original, sessionKey)) };
        await enqueueCollectionMachineInput(content, options);
        return content;
      },
      async enqueueCollectionHttpInput(source: typeof s1 | null, text: string, options?: {
        admission?: Parameters<typeof buildProtectedSessionInputTextRecordV1>[0]['admission'];
        personAccountId?: string;
        reply?: SessionPendingEnqueueByMachineRequestV1['reply'];
        reverse?: true;
        target?: typeof s2;
        localId?: string;
      }) {
        const callerToken = await auth.createToken(source?.accountId ?? options?.personAccountId ?? account.id, undefined, {
          signIn: { none: 'readiness' },
          ...(source ? { kind: 'terminal', authority: 'account_automation' } : { kind: 'account', authority: 'present_user' }),
        });
        const localId = options?.localId ?? crypto.randomUUID();
        const [targetSession, targetMachine] = options?.reverse ? [s1, m1] : [options?.target ?? s2, m2];
        const admission = options?.admission ?? (source ? buildTrustedHostSessionInputAdmissionV1('agent') : undefined);
        const original = admission ? buildProtectedSessionInputTextRecordV1({ text, admission })
          : { role: 'user', content: { type: 'text', text } };
        const targetKey = options?.reverse ? sourceSessionKey : sessionKey;
        const response = await app.inject({
          method: 'POST', url: `/v2/sessions/${targetSession.id}/pending`,
          headers: { authorization: `Bearer ${callerToken}`, 'x-happier-account-stored-content-protocol': '4',
            ...(source ? { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation', 'x-test-verified-session-origin': source.id } : {}) },
          payload: { localId, messageRole: 'user', usageTimingV1: null, targetMachineId: targetMachine.id,
            requestedAction: { v: 1, kind: 'enqueue' },
            ...(source ? { mayWait: true } : {}),
            ...(options?.reply ? { reply: options.reply } : {}),
            content: targetKey ? { t: 'encrypted', c: encodeBase64(encryptWithDataKey(original, targetKey)) }
              : { t: 'plain', v: original } },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ didWrite: true });
        if (source) {
          const original = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: targetSession.id, localId } } });
          expect(original.inputAdmissionReceipt).toMatchObject({ mayWait: true, collectionAccountId: source.accountId });
        }
        return localId;
      },
      waitForPendingAdmissions: (sessionIds: readonly string[]) => {
        const remaining = new Set(sessionIds);
        const admitted = Promise.withResolvers<void>();
        onPendingAdmission = sessionId => {
          remaining.delete(sessionId);
          if (remaining.size !== 0) return;
          onPendingAdmission = undefined;
          admitted.resolve();
        };
        return admitted.promise;
      },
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
      callFrom(sessionId: string, actionId: string, input: Record<string, unknown>) {
        return callIn({ ...witness, agentStartCaller: { kind: 'session', sessionId,
          starterDepth: 0, turnDepth: 0 } }, actionId, input, sessionId);
      },
      async dispatchReceiverFollow(sourceSessionId: string, reverse = false) {
        const [destination, machine] = reverse ? [s1, m1] : [s2, m2];
        const channel = await createRequesterCurrentnessSocketHarness();
        const signal = new AbortController();
        const followToken = await auth.createToken(account.id, undefined, {
          signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user',
        });
        const dispatcher = createSessionFollowOccurrenceDispatcher({
          accountId: account.id, credentials: { token: followToken, encryption: null },
          serverId: homeId, serverHttpBaseUrl, machineId: machine.id, installationId: machine.installationId,
          signal: signal.signal, isCurrent: async () => true, isPersonalCurrent: () => false,
          subscribeInvalidation: () => () => {}, resolveSourceKeyContext: async () => null,
          dispatchPersonal: async () => {},
        });
        try {
          const { observations } = await inTx(tx => observePendingSessionFollowForDestinationInTx(tx, {
            principal: { kind: 'destination_runtime', destinationRuntimeAccountId: account.id,
              authentication: createPresentUserSessionAccessAuthentication() },
            destinationSessionId: destination.id,
          }));
          await dispatcher.dispatchReceiverRange({ destinationSessionId: destination.id, sourceSessionId,
            observations: observations.filter(row => 'sourceSessionId' in row) });
        } finally {
          signal.abort();
          dispatcher.dispose();
          await channel.close();
        }
      },
      sendOwnerMessage,
      sendForTurn: (turn: Partial<Operation['witness']>, input: Record<string, unknown>) =>
        callIn({ ...witness, ...turn }, 'session.message.send', input),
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
      connectOwnerApprovals: async (surface: 'ui' | 'rpc' = 'ui') => {
        const signedIn = { token: await auth.createToken(account.id, undefined, {
          signIn: 'new', kind: 'account', authority: 'present_user' }), encryption: null };
        const store = createCliApprovalsArtifactStore({ credentials: signedIn, credentialsServerId: serverId, serverHttpBaseUrl });
        const executor = createCliActionExecutorFromCredentials({ credentials: signedIn, machineId: m1.id, serverId,
          serverApiUrl: serverHttpBaseUrl, serverIdentityId: homeId, pluginActionExecutionOwner: 'current_process',
          externalActionMachineRequestPrivateKey: m1.keys.secretKey, externalActionMachineInstallationId: m1.installationId,
          actionsSettingsProvider: createActionSettingsProvider({ accountSettings: AccountSettingsSchema.parse({}) }),
          machineAdmissionTransport: (request, options) => machineClient.enqueueSessionPendingByMachine(request, options) });
        return {
          list: async () => (await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsList({ serverId }))).items,
          read: (artifactId: string) => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => store.approvalsGet({ artifactId, serverId })),
          approve: (artifactId: string) => runWithServerHttpBaseUrl(serverHttpBaseUrl, () => executor.execute('approval.request.decide',
            { artifactId, decision: 'approve' }, { surface, authority: 'present_user', actionCaller: { kind: 'host' },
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

  async function registerCollectionPublisher(
    f: Awaited<ReturnType<typeof journey>>, source = false, sessionId = source ? f.s1.id : f.s2.id,
  ) {
    const presence = createSessionPublisherPresence();
    const binding = { accountId: f.account.id, machineId: source ? f.m1.id : f.m2.id, sessionId };
    const socket = createAuthenticatedFakeSocket({
      nsp: { server: createSocketRoomDiscoveryHarness(async () => []) },
    });
    qualifyCurrentAccountStoredContentSocket(socket);
    const publisher = await presence.registerPublisher({
      socket,
      binding,
      completeActivitySnapshot: { state: 'idle', activeCount: 0 },
    });
    if (publisher.status !== 'registered') throw new Error('The receiver publisher did not register');
    const connection = { connectionType: 'session-scoped' as const, socket, userId: f.account.id,
      sessionId: binding.sessionId, machineId: binding.machineId } as unknown as Parameters<typeof sessionUpdateHandler>[2];
    sessionUpdateHandler(f.account.id, socket as unknown as Socket, connection, { presence, binding });
    async function requestThroughSocket(event: string, input: unknown) {
      let response: unknown;
      await getSocketHandler(socket, event)(input, (value: unknown) => { response = value; });
      return response;
    }
    return { actorUserId: f.account.id, sessionId: binding.sessionId,
      publisherAuthority: { ...binding, committedFence: publisher.committedFence },
      requestThroughSocket,
      async claimThroughSocket(options: Readonly<Record<string, unknown>>) {
        return await requestThroughSocket('pending-materialize-next', { sid: binding.sessionId, ...options });
      },
    };
  }

  type QueueDrainMode = 'one_at_a_time' | 'drain_all';
  const queueDrainModes = ['one_at_a_time', 'drain_all'] as const;

  async function connectActivePendingReceiver(
    f: Awaited<ReturnType<typeof journey>>,
    receiver: Awaited<ReturnType<typeof registerCollectionPublisher>>,
    mode: QueueDrainMode,
    turnId: string,
  ) {
    const opening = await db.sessionTurn.findFirstOrThrow({ where: { sessionId: receiver.sessionId, turnId } });
    const credentials = { token: await auth.createToken(f.account.id, undefined, {
      signIn: 'new', kind: 'account', authority: 'present_user',
    }), encryption: null, credentialProvenance: 'stored_session' as const };
    const settingsWrite = await f.app.inject({
      method: 'POST', url: '/v2/account/settings',
      headers: { authorization: `Bearer ${credentials.token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
      payload: { expectedVersion: 0, content: { t: 'plain', v: mode === 'drain_all' ? { sessionPendingQueueDrainMode: mode } : {} } },
    });
    expect(settingsWrite.statusCode, settingsWrite.body).toBe(200);
    expect(settingsWrite.json()).toMatchObject({ success: true });
    const account = await runWithServerHttpBaseUrl(f.serverHttpBaseUrl, () => bootstrapAccountSettingsContext({
      credentials, mode: 'blocking', refresh: 'force', allowCacheFallback: false,
      publication: 'invocation', expectedAccountEncryptionMode: 'plain',
    }));
    expect(account.source).toBe('network');
    expect(account.settings.sessionPendingQueueDrainMode).toBe(mode);
    const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse(
      (await f.app.inject({ method: 'GET', url: '/v1/features' })).json(),
    ) };
    const machineId = receiver.publisherAuthority.machineId;
    const agentState = { capabilities: { inFlightSteerAvailable: true } };
    const { agentStateVersion } = await db.session.update({
      where: { id: receiver.sessionId },
      data: { agentState: JSON.stringify(agentState), agentStateVersion: { increment: 1 } },
      select: { agentStateVersion: true },
    });
    let claim: unknown;
    let claimInput: unknown;
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, input) => {
      if (event === 'pending-materialize-next') {
        claimInput = input;
        claim = await receiver.requestThroughSocket(event, input);
        return claim;
      }
      if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
        return await receiver.requestThroughSocket(event, input);
      }
      return resolveApiSessionSocketDefaultAck(event, input);
    } });
    const client = new ApiSessionClient(credentials.token, createPlainSessionFixture({
      id: receiver.sessionId, metadata: createTestMetadata({ machineId }),
      latestTurnStatus: opening.status === 'in_progress' ? opening.status : null,
      latestTurnStatusObservedAt: Number(opening.updatedAt),
      agentState, agentStateVersion,
    }), {
      localMachineId: machineId, metadataAuthority: { kind: 'owner', credentials },
      durableMutationDeliveryInitiallyActive: false,
      actionsSettingsProvider: createActionSettingsProvider({ credentials, getAccountSettings: () => account.settings }),
      getServerFeaturesSnapshot: () => features,
      transport: {
        serverId: await getOrCreateServerIdentityId(), serverUrl: f.serverHttpBaseUrl,
        createAccountUpdatesSocket: () => createApiSessionSocketStub({ connected: true }),
        createSessionSocketTransport: () => ({ socket, transport: createSocketTransportAdapter(socket) }),
      },
    });
    try {
      await new Promise<void>(resolve => client.once('session-sync-server-contract', resolve));
      return {
        onUserMessage: (deliver: (message: UserMessage) => void) => client.onUserMessage(deliver),
        async claim(marker: string | undefined, signal: AbortSignal) {
          claim = undefined;
          claimInput = undefined;
          const result = await client.materializeNextPendingMessageSafely({
            deliveryTiming: 'after_foreground_ready', collectAfterMinutes: 0,
            ...(marker ? { togetherTurn: { localId: marker, signal } } : {}),
          });
          expect(claim, JSON.stringify(result)).toBeDefined();
          expect(claimInput).toMatchObject({ sid: receiver.sessionId, foregroundState: 'active_steerable' });
          return claim;
        },
        close: () => client.close(),
      };
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  async function connectFirstActAgent(
    f: Awaited<ReturnType<typeof journey>>,
    publisher: Awaited<ReturnType<typeof registerCollectionPublisher>>,
    active: boolean | 'published' = false,
    beforeTurnPublication?: () => Promise<'publish' | 'reject'>,
  ) {
    const { encryption, key } = f.firstActClientCrypto(publisher.sessionId === f.s1.id);
    const credentials = { token: await auth.createToken(f.account.id, undefined, {
      signIn: 'new', kind: 'account', authority: 'present_user',
    }), encryption, credentialProvenance: 'stored_session' as const };
    const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse(
      (await f.app.inject({ method: 'GET', url: '/v1/features' })).json(),
    ) };
    const machineId = publisher.publisherAuthority.machineId;
    const published = active === 'published' ? await db.session.findUniqueOrThrow({
      where: { id: publisher.sessionId }, select: { latestTurnStatus: true, latestTurnStatusObservedAt: true },
    }) : null;
    const agentState = active === true ? { capabilities: { inFlightSteerAvailable: true } } : null;
    const agentStateVersion = active === true ? (await db.session.update({
      where: { id: publisher.sessionId },
      data: { agentState: key ? encodeBase64(encryptWithDataKey(agentState, key)) : JSON.stringify(agentState),
        agentStateVersion: { increment: 1 } },
      select: { agentStateVersion: true },
    })).agentStateVersion : 0;
    let claim: unknown;
    let claimInput: unknown;
    let settlement: unknown;
    const messages: UserMessage[] = [];
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, input) => {
      if (event === 'pending-materialize-next') {
        claimInput = input;
        claim = await publisher.requestThroughSocket(event, input);
        return claim;
      }
      if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
        settlement = await publisher.requestThroughSocket(event, input);
        return settlement;
      }
      if (event === SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1) {
        return await publisher.requestThroughSocket(event, input);
      }
      if (event === 'session-turn-mutation' && beforeTurnPublication) {
        if (await beforeTurnPublication() === 'reject') return { result: 'error', code: 'concurrent_interactive_runs_limit' };
        return await publisher.requestThroughSocket(event, input);
      }
      return resolveApiSessionSocketDefaultAck(event, input);
    } });
    const fixture = createPlainSessionFixture({
      id: publisher.sessionId, metadata: createTestMetadata({ machineId }),
      latestTurnStatus: active === true ? 'in_progress' : published?.latestTurnStatus === 'in_progress' ? 'in_progress' : null,
      latestTurnStatusObservedAt: published?.latestTurnStatusObservedAt == null ? Date.now() : Number(published.latestTurnStatusObservedAt),
      agentState, agentStateVersion,
    });
    const client = new ApiSessionClient(credentials.token, key
      ? { ...fixture, encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey' }
      : fixture, {
      localMachineId: machineId, metadataAuthority: { kind: 'owner', credentials },
      durableMutationDeliveryInitiallyActive: false,
      actionsSettingsProvider: createActionSettingsProvider({ credentials }),
      getServerFeaturesSnapshot: () => features,
      transport: {
        serverId: await getOrCreateServerIdentityId(), serverUrl: f.serverHttpBaseUrl,
        createAccountUpdatesSocket: () => createApiSessionSocketStub({ connected: true }),
        createSessionSocketTransport: () => ({ socket, transport: createSocketTransportAdapter(socket) }),
      },
    });
    try {
      await new Promise<void>(resolve => client.once('session-sync-server-contract', resolve));
      client.onUserMessage(message => { messages.push(message); });
      return {
        client,
        messages,
        async claim(marker?: string, collectAfterMinutes = 0) {
          claim = undefined;
          settlement = undefined;
          const result = await client.materializeNextPendingMessageSafely({
            deliveryTiming: 'after_foreground_ready', collectAfterMinutes,
            ...(marker ? { togetherTurn: { localId: marker, signal: new AbortController().signal } } : {}),
          });
          expect(claim, JSON.stringify(result)).toBeDefined();
          if (marker) expect(claimInput).toMatchObject({
            foregroundState: 'active_steerable', togetherWithLocalId: marker,
          });
          return { claim, settlement, claimInput };
        },
        close: () => client.close(),
      };
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  function firstActTurn(publisher: Awaited<ReturnType<typeof registerCollectionPublisher>>, input: Pick<UserMessage, 'localId'>) {
    if (!input.localId) throw new Error('The CLI did not give the Agent its input id');
    const inputId = input.localId;
    const turnId = randomUUID();
    const lifecycle = createSessionTurnLifecycle({
      session: {
        sessionId: publisher.sessionId,
        enqueueSessionTurnMutation: async mutation => {
          if (mutation.action === 'begin') {
            expect(mutation).toMatchObject({ currentAuthorityInputId: inputId });
            expect(mutation).not.toHaveProperty('startingInputId');
          }
          expect(await publisher.requestThroughSocket('session-turn-mutation', mutation)).toMatchObject({
            result: 'success', applied: true,
          });
        },
      },
      classifyTurnFailure: () => { throw new Error('The Agent stand-in did not report a failure'); },
      readCurrentTurnInput: () => ({ inputId, turnId }),
    });
    return {
      inputId, turnId,
      async start() {
        lifecycle.beginHandedOverTurn(turnId);
        await lifecycle.drainHomeLifecycle();
      },
      async finish() {
        lifecycle.observeRuntimeEvent({ kind: 'turn-complete', sessionId: publisher.sessionId, turnId,
          sequence: 1, emittedAtMs: Date.now() });
        await lifecycle.drainHomeLifecycle();
      },
      close: () => lifecycle.dispose(),
    };
  }

  it.each([
    ['plain', 'idle'], ['e2ee', 'idle'], ['plain', 'running'], ['e2ee', 'running'],
    ['plain', 'other turn'], ['e2ee', 'other turn'],
    ['plain', 'older turn'], ['plain', 'another input'], ['plain', 'colleague'], ['plain', 'visitor'],
  ] as const)('settles an Agent first-act send (%s, %s)', async (mode, receiverState) => {
    const f = await journey(mode, { sameMachine: false, allowAgentSend: true });
    const close: Array<() => void | Promise<void>> = [];
    try {
      const source = await registerCollectionPublisher(f, true);
      const destination = await registerCollectionPublisher(f);
      const sender = await connectFirstActAgent(f, source);
      close.push(sender.close);
      async function claimTurn(cause?: 'colleague' | 'visitor') {
        const message = 'Check the schedule';
        let opening: string;
        if (cause === 'visitor') {
          opening = randomUUID();
          // Substitute the authenticated Embed context at the HTTP boundary.
          // Home still admits the input, writes its receipt, and settles it through the CLI claim.
          expect(await enqueuePendingMessage({
            actorUserId: f.account.id, sessionId: source.sessionId, localId: opening, messageRole: 'user',
            targetMachineId: f.m1.id,
            authentication: { ...createPresentUserSessionAccessAuthentication(), sentByEmbedVisitor: { sentByEmbedVisitor: true } },
            requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: message } } },
          })).toMatchObject({ ok: true, didWrite: true });
        } else {
          if (cause === 'colleague') await grantSharedCollectionAccess(f, source.sessionId);
          opening = await f.enqueueCollectionHttpInput(null, message, { reverse: true,
            ...(cause === 'colleague' ? { personAccountId: f.foreign.accountId } : {}),
          });
        }
        expect((await sender.claim()).claim).toMatchObject({ didMaterialize: true, message: { localId: opening, providerAction: 'send' } });
        const input = sender.messages.at(-1);
        expect(input).toMatchObject({ localId: opening, content: { text: 'Check the schedule' } });
        if (!input) throw new Error('The Agent did not receive the opening');
        const turn = firstActTurn(source, input);
        close.push(turn.close);
        await turn.start();
        const row = await db.sessionMessage.findUniqueOrThrow({ where: {
          sessionId_localId: { sessionId: source.sessionId, localId: turn.inputId },
        } });
        expect(row).toMatchObject({ acceptedTurnId: null, turnStartWitnessId: null });
        if (cause === 'colleague') expect(row.inputAdmissionReceipt).toMatchObject({ actorAccountId: f.foreign.accountId });
        if (cause === 'visitor') expect(row.inputAdmissionReceipt).toMatchObject({ actorAccountId: f.account.id, sentByEmbedVisitor: true });
        const stored = await db.sessionTurn.findUniqueOrThrow({ where: {
          sessionId_turnId: { sessionId: source.sessionId, turnId: turn.turnId },
        } });
        expect(readStoredSessionTurnAuthorityInput(stored.transcriptAnchorsJson))
          .toMatchObject({ localId: turn.inputId, turnId: turn.turnId });
        return { turn, seq: row.seq };
      }
      const first = await claimTurn(receiverState === 'colleague' || receiverState === 'visitor' ? receiverState : undefined);
      let sending = first;
      let claimed = first;
      if (receiverState === 'other turn' || receiverState === 'older turn' || receiverState === 'another input') {
        expect(await resolveAcceptedPendingDelivery({ ...source, localId: first.turn.inputId,
          // Clear the delivery queue without recording a Turn against the input in the input-only mismatch case.
          ...(receiverState === 'another input' ? {} : { acceptedTurn: { kind: 'newTurn', turnId: first.turn.turnId } }),
        })).toMatchObject({ ok: true, didResolve: true });
        if (receiverState === 'another input') {
          expect(await db.sessionMessage.findUniqueOrThrow({ where: {
            sessionId_localId: { sessionId: source.sessionId, localId: first.turn.inputId },
          } })).toMatchObject({ acceptedTurnId: null, turnStartWitnessId: null });
        }
        await first.turn.finish();
        const latest = await claimTurn();
        if (receiverState === 'older turn') claimed = latest;
        else sending = latest;
      }
      let marker: string | undefined;
      if (receiverState === 'running') {
        const idle = await connectFirstActAgent(f, destination);
        close.push(idle.close);
        marker = await f.enqueueCollectionHttpInput(null, 'Start working');
        expect((await idle.claim()).claim).toMatchObject({ didMaterialize: true, message: { localId: marker } });
        const [opening] = idle.messages;
        if (!opening) throw new Error('The receiver Agent did not receive the opening');
        const running = firstActTurn(destination, opening);
        close.push(running.close);
        await running.start();
        expect(await resolveAcceptedPendingDelivery({ ...destination, localId: marker,
          acceptedTurn: { kind: 'newTurn', turnId: running.turnId } })).toMatchObject({ ok: true, didResolve: true });
        await idle.close();
      }
      const receiver = await connectFirstActAgent(f, destination, receiverState === 'running');
      close.push(receiver.close);
      const message = 'The schedule is ready';
      const sent = await f.sendForTurn({
        turnId: sending.turn.turnId, inputId: claimed.turn.inputId,
        userMessageSeq: claimed.seq, userMessageSeqs: [claimed.seq],
      }, { sessionId: destination.sessionId, message });
      expect(sent, JSON.stringify({ sent, refusals: f.requests.filter(request => request.status >= 400) }))
        .toMatchObject({ ok: true, result: { status: 'accepted' } });
      // One sender ends without writing or acknowledging provider acceptance.
      if (receiverState === 'idle') await sending.turn.finish();
      const { claim, settlement, claimInput } = await receiver.claim(marker);
      if (receiverState !== 'idle' && receiverState !== 'running') {
        expect(settlement).toMatchObject({ result: { status: 'rejected', code: 'session_input_invalid' } });
        expect(receiver.messages).toEqual([]);
        expect(await f.pending(destination.sessionId)).toEqual(expect.arrayContaining([
          expect.objectContaining({ status: 'discarded', discardedReason: 'session_input_invalid' }),
        ]));
      } else {
        const pending = (await f.pending(destination.sessionId)).map(row => ({
          localId: row.localId, status: row.status, requestedAction: row.requestedAction,
          discardedReason: row.discardedReason,
        }));
        expect(claim, JSON.stringify({ claim, claimInput, pending })).toMatchObject({ ok: true, didMaterialize: true, message: {
          providerAction: receiverState === 'running' ? 'steer' : 'send',
        } });
        expect(settlement, JSON.stringify(settlement)).toMatchObject({ result: { status: 'accepted' } });
        expect(receiver.messages).toMatchObject([{ content: { text: message } }]);
      }
    } finally {
      for (const teardown of close.reverse()) await teardown();
      await f.close();
    }
  });

  it.each([
    'colleague quiet Follow', 'colleague quiet Follow accepted between reads', 'owner only', 'visitor note', 'earlier turn', 'Run',
  ] as const)('marks a first-act message for its claimed context (%s)', async context => {
    const f = await journey('plain', { sameMachine: false, allowAgentSend: true });
    const close: Array<() => void | Promise<void>> = [];
    try {
      const source = await registerCollectionPublisher(f, true);
      let sender = await connectFirstActAgent(f, source);
      close.push(sender.close);
      const createPromptQueue = (session: ApiSessionClient) => createPermissionModeQueueState({
        session, agentTargetKey: 'agent:happier.agent.codex/codex', initialPermissionMode: 'default',
      }).messageQueue;
      let messageQueue = createPromptQueue(sender.client);
      const acceptBetweenReads = context === 'colleague quiet Follow accepted between reads';
      const hasColleagueFollow = context === 'colleague quiet Follow' || acceptBetweenReads;
      const expectsMark = hasColleagueFollow || context === 'visitor note';
      let contextId: string | undefined;
      if (hasColleagueFollow || context === 'earlier turn') {
        await grantSharedCollectionAccess(f, source.sessionId);
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.foreign.id,
          createdByAccountId: f.foreign.accountId, accountId: f.account.id, accessLevel: 'view', canApprovePermissions: false } });
        expect(await setSessionFollowSource({ accountId: f.foreign.accountId, sourceSessionId: f.foreign.id,
          destinationSessionId: source.sessionId, policy: { preset: 'quiet' },
          authentication: createPresentUserSessionAccessAuthentication() })).toMatchObject({ ok: true });
        const reportId = randomUUID();
        await db.sessionMessage.create({ data: { sessionId: f.foreign.id, localId: reportId, seq: 1,
          messageRole: 'event',
          content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: reportId,
            data: { type: 'worker-report', summary: 'Quiet Follow update' } } } },
          transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.session.update({ where: { id: f.foreign.id }, data: { seq: 1 } });
        await f.dispatchReceiverFollow(f.foreign.id, true);
        const [quiet] = await f.pending(source.sessionId);
        expect(quiet?.inputAdmissionReceipt).toMatchObject({
          followDeliveryV1: { delivery: 'next_turn' }, followSetByAnotherPerson: true,
        });
        if (!quiet) throw new Error('Home did not queue the Follow');
        contextId = quiet.localId;
      } else if (context === 'visitor note') {
        contextId = randomUUID();
        const payload = { action: 'discard' as const, paths: ['src/app.ts'] };
        // Substitute the authenticated Embed context at the same admission boundary as the visitor opening test.
        expect(await enqueuePendingMessage({
          actorUserId: f.account.id, sessionId: source.sessionId, localId: contextId, messageRole: 'user',
          targetMachineId: f.m1.id,
          authentication: { ...createPresentUserSessionAccessAuthentication(), sentByEmbedVisitor: { sentByEmbedVisitor: true } },
          requestedAction: { v: 1, kind: 'enqueue' }, nextTurnNote: FILE_REVIEW_NOTE_KIND,
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: formatFileReviewNoteV1(payload) },
            meta: { happier: { kind: FILE_REVIEW_NOTE_KIND, payload } } } },
        })).toMatchObject({ ok: true, didWrite: true });
        expect((await f.pending(source.sessionId))[0]?.inputAdmissionReceipt).toMatchObject({
          actorAccountId: f.account.id, sentByEmbedVisitor: true,
        });
      } else if (context === 'Run') {
        await grantSharedCollectionAccess(f, source.sessionId);
        const runId = randomUUID();
        const localId = randomUUID();
        expect(await enqueuePendingMessage({
          actorUserId: f.foreign.accountId, sessionId: source.sessionId, localId, messageRole: 'user',
          targetMachineId: f.m1.id, targetExecutionRunId: runId,
          authentication: createPresentUserSessionAccessAuthentication(),
          requestedAction: { v: 1, kind: 'enqueue' },
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Check the Run' },
            meta: withParticipantRecipientV1({}, { kind: 'execution_run', runId }) } },
        })).toMatchObject({ ok: true, didWrite: true });
        expect(await materializeNextPendingMessage({ ...source, ...readyForPending, targetExecutionRunId: runId,
          expectedSidechainId: randomUUID() })).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
        expect((await f.pending(source.sessionId))[0]).toMatchObject({
          localId, status: 'queued', deliveryState: 'delivering', targetExecutionRunId: runId,
          inputAdmissionReceipt: { actorAccountId: f.foreign.accountId },
        });
      }

      if (contextId) {
        expect((await sender.claim()).claim).toMatchObject({ didMaterialize: true, message: { localId: contextId } });
        expect(messageQueue.getContextOnlyMessages()).toMatchObject([{ localId: contextId }]);
      }
      async function claimOwner(retainedId?: string) {
        const ownerId = await f.enqueueCollectionHttpInput(null, 'Check the schedule', { reverse: true });
        const { claim, claimInput } = await sender.claim();
        expect(claim).toMatchObject({ didMaterialize: true, message: { localId: ownerId } });
        if (retainedId) expect(claimInput).toMatchObject({ retainedContext: { localIds: [retainedId] } });
        expect(messageQueue.size()).toBe(1);
        const batch = await messageQueue.waitForMessagesAndGetAsString();
        if (!batch) throw new Error('The Agent did not receive an input');
        expect(batch.message.localId).toBe(ownerId);
        return batch.message;
      }
      if (context === 'earlier turn' && contextId) {
        const earlier = firstActTurn(source, await claimOwner(contextId));
        close.push(earlier.close);
        await earlier.start();
        for (const localId of [contextId, earlier.inputId]) {
          expect(await resolveAcceptedPendingDelivery({ ...source, localId,
            acceptedTurn: { kind: 'newTurn', turnId: earlier.turnId } })).toMatchObject({ ok: true, didResolve: true });
          expect(await db.sessionMessage.findUniqueOrThrow({ where: {
            sessionId_localId: { sessionId: source.sessionId, localId },
          } })).toMatchObject({ acceptedTurnId: earlier.turnId });
        }
        await earlier.finish();
        // Settlement was driven through Home directly. Rejoin with a fresh CLI queue for the next turn.
        sender = await connectFirstActAgent(f, source);
        close.push(sender.close);
        messageQueue = createPromptQueue(sender.client);
        contextId = undefined;
      }
      const prompt = await claimOwner(contextId);
      if (contextId) {
        if (context === 'visitor note') expect(prompt.fileReviewNoteContext).toMatchObject([{ localId: contextId }]);
        else expect(prompt.followDeliveries).toMatchObject([{ localInputId: contextId }]);
        expect(await f.pending(source.sessionId)).toEqual(expect.arrayContaining([
          expect.objectContaining({ localId: contextId, status: 'queued', deliveryState: 'delivering', targetExecutionRunId: null }),
        ]));
      }
      const turn = firstActTurn(source, prompt);
      close.push(turn.close);
      await turn.start();
      const opening = await db.sessionMessage.findUniqueOrThrow({ where: {
        sessionId_localId: { sessionId: source.sessionId, localId: turn.inputId },
      } });
      expect(opening.acceptedTurnId).toBeNull();

      if (acceptBetweenReads) {
        const localId = contextId;
        if (!localId) throw new Error('Home did not claim the quiet Follow');
        let accepted = false;
        async function acceptAfterFirstRead<T>(read: PromiseLike<T>): Promise<T> {
          const rows = await read;
          if (!accepted) {
            expect(await resolveAcceptedPendingDelivery({ ...source, localId,
              acceptedTurn: { kind: 'newTurn', turnId: turn.turnId } })).toMatchObject({ ok: true, didResolve: true });
            accepted = true;
          }
          return rows;
        }
        // Separate SQLite statements let each read see the latest commit, as Read Committed would.
        // The extension only wraps the reader. Provider acceptance uses Home's own transaction.
        const reads = db.$extends({
          query: {
            sessionMessage: { findMany: ({ args, query }) => acceptAfterFirstRead(query(args)) },
            sessionPendingMessage: { findMany: ({ args, query }) => acceptAfterFirstRead(query(args)) },
          },
        });
        const askedByColleague = await isOwnWorkAskedByColleagueInTx(reads as unknown as Tx, {
          accountId: f.account.id, sourceSessionId: source.sessionId, turnId: turn.turnId, includeClaimedInputs: true,
        });
        const key = { sessionId_localId: { sessionId: source.sessionId, localId } };
        expect(await db.sessionPendingMessage.findUnique({ where: key })).toBeNull();
        expect(await db.sessionMessage.findUniqueOrThrow({ where: key })).toMatchObject({
          acceptedTurnId: turn.turnId, inputAdmissionReceipt: { followSetByAnotherPerson: true },
        });
        expect(askedByColleague).toBe(true);
      }

      const destination = await registerCollectionPublisher(f);
      const receiver = await connectFirstActAgent(f, destination);
      close.push(receiver.close);
      const message = 'The schedule is ready';
      expect(await f.sendForTurn({
        turnId: turn.turnId, inputId: turn.inputId, userMessageSeq: opening.seq, userMessageSeqs: [opening.seq],
      }, { sessionId: destination.sessionId, message })).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect((await receiver.claim()).settlement).toMatchObject({ result: { status: 'accepted' } });
      const [delivered] = receiver.messages;
      expect(delivered).toMatchObject({ content: { text: message } });
      if (!delivered?.localId) throw new Error('The receiver Agent did not receive the message');
      const stored = await db.sessionMessage.findUniqueOrThrow({ where: {
        sessionId_localId: { sessionId: destination.sessionId, localId: delivered.localId },
      } });
      expect(stored.inputAdmissionReceipt).not.toBeNull();
      if (expectsMark) expect(stored.inputAdmissionReceipt).toMatchObject({ followSetByAnotherPerson: true });
      else expect(stored.inputAdmissionReceipt).not.toHaveProperty('followSetByAnotherPerson');
    } finally {
      for (const teardown of close.reverse()) await teardown();
      await f.close();
    }
  });

  it.each(['publish', 'reject', 'cancel'] as const)('settles a first-act Action after the blocked Turn begin (%s)', async outcome => {
    await withConfiguredDaemonTestHome({ prefix: 'first-act-publication-' }, async () => {
      const f = await journey('plain', { sameMachine: false, allowAgentSend: true });
      const offered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<'publish' | 'reject'>();
      const readPublication = Promise.withResolvers<void>();
      const cancellation = new AbortController();
      const close: Array<() => void | Promise<void>> = [];
      try {
        const source = await registerCollectionPublisher(f, true);
        const destination = await registerCollectionPublisher(f);
        const sender = await connectFirstActAgent(f, source, false, () => {
          offered.resolve();
          return release.promise;
        });
        close.push(sender.close);
        const inputId = await f.enqueueCollectionHttpInput(null, 'Check the schedule', { reverse: true });
        expect((await sender.claim()).claim).toMatchObject({ didMaterialize: true, message: { localId: inputId } });
        const openingId = sender.messages.at(-1)?.localId;
        if (!openingId) throw new Error('The Agent did not receive the opening');
        const turnId = randomUUID();
        const lifecycle = createSessionTurnLifecycle({
          session: sender.client,
          classifyTurnFailure: () => { throw new Error('The Agent stand-in did not report a failure'); },
          readCurrentTurnInput: () => ({ inputId: openingId, turnId }),
        });
        close.push(() => lifecycle.dispose());
        await sender.client.activateDurableMutationDelivery();
        lifecycle.beginHandedOverTurn(turnId);
        await offered.promise;
        const turnKey = { sessionId_turnId: { sessionId: source.sessionId, turnId } };
        expect(await db.sessionTurn.findUnique({ where: turnKey })).toBeNull();

        const daemon = await createSessionDaemonAuthorityFixture({
          sessionId: source.sessionId,
          execute: async operation => {
            const stored = await db.sessionTurn.findUnique({ where: turnKey });
            return { ok: true, result: { authorityInput: readStoredSessionTurnAuthorityInput(stored?.transcriptAnchorsJson) ?? null,
              witness: operation.witness } };
          },
        });
        close.push(daemon.close);
        const row = await db.sessionMessage.findUniqueOrThrow({ where: {
          sessionId_localId: { sessionId: source.sessionId, localId: openingId },
        } });
        const client = {
          sessionId: source.sessionId,
          getServerBinding: () => sender.client.getServerBinding(),
          rpcHandlerManager: sender.client.rpcHandlerManager,
          updateMetadata: sender.client.updateMetadata.bind(sender.client),
          getActiveTurnAdmissionWitness: () => ({ turnId, inputId: openingId,
            userMessageSeq: row.seq, userMessageSeqs: [row.seq],
            agentStartCaller: { kind: 'session' as const, sessionId: source.sessionId, starterDepth: 0, turnDepth: 0 },
          }),
          readTurnStartPublication: (id: string) => {
            const publication = sender.client.readTurnStartPublication(id);
            if (publication) readPublication.resolve();
            return publication;
          },
        };
        const executor = createSessionAccountActionExecutor({ client, base: {
          execute: async () => { throw new Error('Expected the daemon Send path'); },
        } });
        const action = executor.execute('session.message.send', { sessionId: destination.sessionId, message: 'The schedule is ready' },
          { surface: 'agent', signal: cancellation.signal });
        close.push(async () => { await action; });
        expect(await Promise.race([
          readPublication.promise.then(() => 'waiting for Home'),
          action.then(result => ({ dispatchedBeforeHome: result })),
        ])).toBe('waiting for Home');
        expect(daemon.actionRequestCount).toBe(0);
        if (outcome === 'cancel') {
          cancellation.abort();
          await expect(action).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
        } else {
          release.resolve(outcome);
          if (outcome === 'publish') {
            await expect(action).resolves.toMatchObject({ ok: true, result: {
              authorityInput: { localId: inputId, turnId }, witness: { inputId, turnId },
            } });
          } else {
            await expect(action).resolves.toMatchObject({ ok: false, errorCode: 'concurrent_interactive_runs_limit' });
          }
        }
        expect(daemon.actionRequestCount).toBe(outcome === 'publish' ? 1 : 0);
      } finally {
        release.resolve('publish');
        try {
          for (const teardown of close.reverse()) await teardown();
        } finally { await f.close(); }
      }
    });
  });

  async function enqueueTogetherQuestion(f: Awaited<ReturnType<typeof journey>>) {
    const sourceSession = { sourceSessionId: f.s1.id, sourceTurnId, sourceInputId, via: 'action' } as const;
    const mode = 'return';
    const host = buildTrustedHostSessionInputAdmissionV1('agent');
    return await f.enqueueCollectionMachineInput({ t: 'plain', v: buildProtectedSessionInputTextRecordV1({
      text: 'Can you check this?', admission: { ...host, request: { ...host.request, sourceSession, replyIntent: { mode } } },
    }) }, { reply: { mode, sourceSession } });
  }

  async function grantSharedCollectionAccess(f: Awaited<ReturnType<typeof journey>>, sessionId = f.s2.id) {
    await db.sessionGrant.create({
      data: { principalKind: 'account', sessionId, createdByAccountId: f.account.id,
        accountId: f.foreign.accountId, accessLevel: 'edit', canApprovePermissions: true },
    });
  }

  const readyForPending = { deliveryState: 'provider', deliveryTiming: 'after_foreground_ready',
    foregroundState: 'ready', collectAfterMinutes: 0 } as const;

  async function acceptTogetherOpening(
    receiver: Awaited<ReturnType<typeof registerCollectionPublisher>>, localId: string, turnId: string = randomUUID(),
  ) {
    const now = BigInt(Date.now());
    await db.sessionTurn.create({ data: { sessionId: receiver.sessionId, turnId,
      status: 'in_progress', startedAt: now, updatedAt: now } });
    expect(await resolveAcceptedPendingDelivery({ ...receiver, localId, acceptedTurn: { kind: 'newTurn', turnId } }))
      .toMatchObject({ ok: true, didResolve: true });
    return turnId;
  }

  async function startSendingTurn(f: Awaited<ReturnType<typeof journey>>) {
    const sender = await registerCollectionPublisher(f, true);
    const localId = await f.enqueueCollectionHttpInput(null, 'Check the schedule', { reverse: true, localId: sourceInputId });
    const claim = await sender.claimThroughSocket(readyForPending);
    expect(claim).toMatchObject({ ok: true, didMaterialize: true, message: { localId, providerAction: 'send' } });
    await acceptTogetherOpening(sender, localId, sourceTurnId);
    expect(await db.sessionMessage.findUnique({ where: { sessionId_localId: { sessionId: f.s1.id, localId } } }))
      .toMatchObject({ acceptedTurnId: sourceTurnId, seq: 1 });
  }

  it.each(['ordinary', 'question', 'other Account', 'no mid-turn input', 'turn ending'] as const)(
    'delivers a waiting input in the right turn (%s)', async kind => {
      const f = await journey();
      try {
        const receiver = await registerCollectionPublisher(f);
        const openingLocalId = await f.enqueueCollectionHttpInput(null, 'Start working');
        const opening = await db.sessionPendingMessage.findUniqueOrThrow({ where: {
          sessionId_localId: { sessionId: f.s2.id, localId: openingLocalId },
        } });
        expect(await receiver.claimThroughSocket(readyForPending)).toMatchObject({
          ok: true, didMaterialize: true, message: { localId: openingLocalId, providerAction: 'send' },
        });
        const openedTurnId = await acceptTogetherOpening(receiver, openingLocalId);

        if (kind === 'other Account') {
          await grantSharedCollectionAccess(f);
          await f.enqueueCollectionHttpInput(f.foreign, 'Another person writes');
        } else if (kind === 'question') {
          await startSendingTurn(f);
          await enqueueTogetherQuestion(f);
        } else {
          const sent = await f.call('session.message.send', { sessionId: f.s2.id, message: 'A peer writes' });
          expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
        }
        const rows = await f.pending(f.s2.id);
        const waiting = rows.find(row => row.localId !== openingLocalId);
        if (!waiting) throw new Error('Missing admitted input');
        expect(waiting.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
        if (kind !== 'other Account') {
          expect(samePendingCollectionRights(readPendingCollectionRights(opening.inputAdmissionReceipt),
            readPendingCollectionRights(waiting.inputAdmissionReceipt))).toBe(true);
        }
        const claimActive = () => receiver.claimThroughSocket({
          ...readyForPending, foregroundState: kind === 'no mid-turn input' ? 'active_unsteerable' : 'active_steerable',
          togetherWithLocalId: openingLocalId,
        });
        const steer = kind === 'ordinary' || kind === 'question';
        const expected = (providerAction: 'steer' | 'send') => ({
          ok: true, didMaterialize: true, message: { localId: waiting.localId, providerAction },
        });
        if (kind === 'turn ending') {
          const claims = await Promise.all([receiver.claimThroughSocket(readyForPending), claimActive()]);
          const deliveries = claims.flatMap(claim => {
            const result = claim as { didMaterialize?: boolean; message?: { localId: string; updatedAt: number } };
            return result.didMaterialize && result.message ? [result.message] : [];
          });
          expect(deliveries.map(message => message.localId)).toEqual(deliveries.map(() => waiting.localId));
          expect([...new Set(deliveries.map(message => message.updatedAt))]).toEqual([expect.any(Number)]);
        } else {
          expect(await claimActive()).toMatchObject(steer ? expected('steer') : {
            ok: true, didMaterialize: false, deferredReason: 'waiting_for_foreground_turn',
          });
          if (!steer) expect(await receiver.claimThroughSocket(readyForPending)).toMatchObject(expected('send'));
        }
        expect(await resolveAcceptedPendingDelivery({ ...receiver, localId: waiting.localId,
          ...(steer ? { acceptedTurn: { kind: 'steer', turnId: openedTurnId } } : {}) }))
          .toMatchObject({ ok: true, didResolve: true });
        expect(await receiver.claimThroughSocket(readyForPending)).toMatchObject({ ok: true, didMaterialize: false });
        expect(await db.sessionMessage.count({ where: { sessionId: f.s2.id, localId: waiting.localId } })).toBe(1);
      } finally { await f.close(); }
    },
  );

  const activeQueueCases = [
    { sender: 'visitor', title: 'starts a separate turn for a second visitor' },
    { sender: 'chat to agent turn', title: 'starts a separate turn for chat text during an unnamed Agent turn' },
    { sender: 'chat', title: 'starts a separate turn for a connected chat message' },
    { sender: 'approved chat', title: 'starts a separate turn for a connected chat message after the owner approves sending it' },
    { sender: 'guest', title: 'keeps a borrowed-computer guest and the person they forward for out of the running shared turn' },
    { sender: 'cli peer', title: 'delivers a peer message during a turn started by the default CLI send' },
    { sender: 'app peer', title: 'delivers a peer message during a turn started by an App message' },
    { sender: 'cli question', title: 'delivers a peer question during a turn started by the default CLI send' },
    { sender: 'app question', title: 'delivers a peer question during a turn started by an App message' },
    { sender: 'typed head', title: 'respects the drain preference for a typed message ahead of a peer' },
    { sender: 'other account', title: 'keeps a peer from another Account out of the running turn' },
  ] as const;
  it.each(queueDrainModes.flatMap(mode => activeQueueCases.map(({ title, sender }) =>
    [`${title} (${mode})`, sender, mode] as const,
  )))('%s', async (_title, sender, mode) => {
    const f = await journey('plain', {
      sameMachine: sender !== 'guest', allowAgentSend: sender !== 'approved chat', borrowedSource: sender === 'guest',
    });
    let activeReceiver: Awaited<ReturnType<typeof connectActivePendingReceiver>> | undefined;
    try {
      if (sender !== 'guest' && sender !== 'visitor' && sender !== 'other account') await startSendingTurn(f);
      const receiver = await registerCollectionPublisher(f);
      const serverId = await getOrCreateServerIdentityId();
      const session = { sessionId: f.s2.id, ownAccountId: f.account.id, createdHere: true,
        readLastTypedSender: async () => null, didOthersWrite: async () => false, getServerIdentityId: () => serverId };
      const persona = { serverId, sessionId: f.s1.id };
      const visitorCause = (requestRef: string) => ({ requestRef, requester: null, fromAnotherPerson: true as const, persona, origin: null });
      if (sender !== 'guest') expect(await setSessionManager({ accountId: f.account.id, sessionId: f.s2.id, managerSessionId: f.s1.id,
        expectedManagerSessionId: null, authentication: createPresentUserSessionAccessAuthentication() })).toMatchObject({ ok: true });

      const readInput = async (localId: string): Promise<UserMessage> => {
        const { content, inputAdmissionReceipt, messageRole } = await db.sessionPendingMessage.findUniqueOrThrow({
          where: { sessionId_localId: { sessionId: f.s2.id, localId } },
        });
        if (content.t !== 'plain') throw new Error('Expected plain test fixture');
        const body = UserMessageSchema.parse(content.v);
        const request = readSessionInputRequest(body.meta, 'stored');
        const meta = request ? projectSettledSessionInputMeta({
          meta: body.meta, request, inputAdmissionReceipt,
          authority: settleSessionInputRequest({ request, inputAdmissionReceipt, currentSessionPermissionCeiling: 'default' }),
        }) : body.meta;
        return UserMessageSchema.parse({
          ...body, meta, localId, inputAdmissionReceipt,
          actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({
            requestRef: localId, persona: { serverId, sessionId: f.s2.id }, messageRole, inputAdmissionReceipt,
            inputAuthority: readSessionInputAuthority(meta, 'stored'), origin: null,
          }),
        });
      };

      const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
        mode => JSON.stringify(mode), { batcher: messages => messages[0]! },
      );
      const turnRequester = createTurnRequester(session);
      let admitted: Parameters<typeof resolveNativeSteerAuthority>[0] = null;
      const handlers: Array<(message: UserMessage) => void> = [];
      const steerText = vi.fn(async () => {});
      const rejectPromptBeforeProvider = vi.fn();
      registerPermissionModeMessageQueueBinding({
        session: { sessionId: f.s2.id, onUserMessage: handler => { handlers.push(handler); } },
        queue, turnRequester, getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {},
        inFlightSteer: {
          isTurnInFlight: () => admitted !== null, supportsInFlightSteer: () => true,
          canSteerPrompt: message => resolveNativeSteerAuthority(admitted, { ...message, inputId: message?.localId ?? '' }) !== null,
          steerText, registerProviderAcceptedEffect: () => undefined,
          readStructuredInputDispatchServices: () => ({
            sessionId: f.s2.id, reconcileSessionInputForProviderDispatch: async () => 'admitted',
          }),
          rejectPromptBeforeProvider,
        },
      });
      const [deliver] = handlers;
      if (!deliver) throw new Error('Missing user message handler');
      const deliverClaim = async (claim: unknown, localId: string, providerAction: 'send' | 'steer') => {
        expect(claim).toMatchObject({ ok: true, didMaterialize: true, message: { localId, providerAction } });
        const { message } = claim as { message: { providerAction: 'send' | 'steer'; requestedAction: unknown } };
        deliver({ ...await readInput(localId), pendingProviderAction: message.providerAction,
          pendingRequestedAction: PendingMessageRequestedActionV1Schema.parse(message.requestedAction),
          ...(providerAction === 'steer' ? { pendingTogetherTurnSignal: new AbortController().signal } : {}),
        });
      };
      let opening: string;
      if (sender === 'visitor') {
        const sent = await f.sendForTurn({ actionRequestAttributionV1: visitorCause('first-visitor') },
          { sessionId: f.s2.id, message: 'First visitor writes' });
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
        const [row] = await f.pending(f.s2.id);
        if (!row) throw new Error('Missing opening input');
        opening = row.localId;
      } else if (sender === 'chat to agent turn') {
        const sent = await f.call('session.message.send', { sessionId: f.s2.id, message: 'Agent opens the turn' });
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
        const [row] = await f.pending(f.s2.id);
        if (!row) throw new Error('Missing opening Agent input');
        opening = row.localId;
      } else if (sender === 'cli peer' || sender === 'cli question') {
        const sent = await f.sendOwnerMessage('Owner writes');
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
        if (!sent.ok) throw new Error('The CLI send was refused');
        opening = sent.localId;
      } else {
        opening = await f.enqueueCollectionHttpInput(null, 'Owner writes');
      }
      await deliverClaim(await receiver.claimThroughSocket(readyForPending), opening, 'send');
      const prompt = (await queue.waitForMessagesAndGetAsString(AbortSignal.abort()))?.message;
      if (!prompt) throw new Error('The opening did not reach the Agent queue');
      const requestedBy = await turnRequester.resolve(prompt);
      expect(requestedBy).toMatchObject(sender === 'visitor'
        ? { requester: null, fromAnotherPerson: true }
        : sender === 'chat to agent turn' ? { requester: null } : { requester: { accountId: f.account.id } });
      const marker = readTogetherOpeningLocalId(prompt, opening, requestedBy, session);
      const turnId = await acceptTogetherOpening(receiver, opening);
      admitted = { turnId, inputId: opening, userMessageSeq: 1, userMessageSeqs: [1],
        actionRequestAttributionV1: requestedBy,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } };
      const live = activeReceiver = await connectActivePendingReceiver(f, receiver, mode, turnId);
      live.onUserMessage(deliver);
      const foreground = new AbortController();
      const claimActive = () => live.claim(marker, foreground.signal);

      if (sender === 'typed head' || sender === 'other account') {
        if (sender === 'other account') await grantSharedCollectionAccess(f);
        const first = await f.enqueueCollectionHttpInput(sender === 'typed head' ? null : f.foreign, 'First waiting message');
        if (sender === 'typed head') {
          const sent = await f.call('session.message.send', { sessionId: f.s2.id, message: 'A peer writes behind it' });
          expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
        }
        if (sender === 'typed head' && mode === 'drain_all') {
          expect(await claimActive()).toMatchObject({ ok: true, didMaterialize: true, message: { localId: first, providerAction: 'steer' } });
        } else {
          expect(await claimActive()).toMatchObject({
            ok: true, didMaterialize: false, deferredReason: 'waiting_for_foreground_turn',
          });
          expect(steerText).not.toHaveBeenCalled();
          expect(await receiver.claimThroughSocket(readyForPending)).toMatchObject({
            ok: true, didMaterialize: true, message: { localId: first, providerAction: 'send' },
          });
        }
        return;
      }

      if (sender === 'guest') {
        await grantSharedCollectionAccess(f);
        const guest = f.s1.accountId;
        expect(guest).not.toBe(f.m1.accountId);
        const third = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const written = await f.enqueueCollectionHttpInput(f.s1, 'Guest writes');
        const forwarded = await f.callForPerson(third.id, 'session.message.send', {
          sessionId: f.s2.id, message: 'A third person asks',
        });
        expect(forwarded, JSON.stringify(forwarded)).toMatchObject({ ok: false, errorCode: 'permission_denied' });
        await checkWaitingInput(written);
        expect(await f.pending(f.s2.id)).toMatchObject([{ localId: written }]);
        expect(steerText).not.toHaveBeenCalled();
        return;
      }

      async function checkWaitingInput(localId: string) {
        const claim = await claimActive();
        if (typeof claim === 'object' && claim !== null && 'didMaterialize' in claim && claim.didMaterialize) {
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(steerText).not.toHaveBeenCalled();
          expect(rejectPromptBeforeProvider).toHaveBeenCalledWith(expect.objectContaining({
            localIds: [localId], reason: 'conditional_steer_unavailable',
          }));
          expect(await blockPendingDelivery({ ...receiver, localId, reason: 'conditional_steer_unavailable' }))
            .toMatchObject({ ok: true, didUpdate: true });
        } else {
          expect(claim).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_foreground_turn' });
        }
      }

      const isChat = sender === 'chat to agent turn' || sender === 'chat' || sender === 'approved chat';
      const chatSource = {
        kind: 'mediatedExternal', mediatorPluginId: 'happier.channels', sourceRef: 'chat', sourceRevisionOrEpoch: '1:1',
        admittedPermissionCeiling: 'default', remoteApprovalMaxScope: 'off',
      } as const;
      const cause = sender === 'visitor' ? visitorCause('second-visitor') : {
        requestRef: 'request', requester: isChat ? null : { serverId, accountId: f.account.id }, persona, origin: null,
      };
      const input = { sessionId: f.s2.id, message: 'Please check the schedule' };
      const isPeer = sender === 'cli peer' || sender === 'app peer';
      const isQuestion = sender === 'cli question' || sender === 'app question';
      const text = isQuestion ? 'Can you check this?' : input.message;
      if (isQuestion) await enqueueTogetherQuestion(f);
      const sent = isQuestion ? undefined : isPeer ? await f.call('session.message.send', input)
        : await f.sendForTurn({ actionRequestAttributionV1: cause,
        ...(isChat ? { causalPermissionAuthority: {
          kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default', sourceAuthority: chatSource,
        } } : {}),
      }, input);
      if (sender === 'approved chat') {
        const owner = await f.connectOwnerApprovals('rpc');
        expect(await f.pending(f.s2.id)).toHaveLength(0);
        const [ask] = await owner.list();
        expect(ask, JSON.stringify(sent)).toMatchObject({ actionId: 'session.message.send', status: 'open' });
        if (!ask) throw new Error('Missing approval request');
        const decided = await owner.approve(ask.artifactId);
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
      } else if (!isQuestion) {
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      }
      const [waiting] = await f.pending(f.s2.id);
      if (!waiting) throw new Error('Missing waiting input');
      if (isPeer || isQuestion) {
        expect(await claimActive()).toMatchObject({
          ok: true, didMaterialize: true, message: { localId: waiting.localId, providerAction: 'steer' },
        });
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(steerText).toHaveBeenCalledOnce();
        expect(steerText).toHaveBeenCalledWith(expect.stringContaining(text),
          expect.objectContaining({ localId: waiting.localId }));
        expect(await resolveAcceptedPendingDelivery({ ...receiver, localId: waiting.localId,
          acceptedTurn: { kind: 'steer', turnId } })).toMatchObject({ ok: true, didResolve: true });
        expect(await db.sessionTurn.findMany({ where: { sessionId: f.s2.id }, select: { turnId: true, status: true } }))
          .toEqual([{ turnId, status: 'in_progress' }]);
        return;
      }
      if (isChat) {
        const candidate = await readInput(waiting.localId);
        expect(readSessionInputAuthority(candidate.meta, 'stored')?.sourceAuthority).toMatchObject({
          mediatorPluginId: chatSource.mediatorPluginId, sourceRef: chatSource.sourceRef,
        });
      }
      await checkWaitingInput(waiting.localId);
      expect(await receiver.claimThroughSocket(readyForPending)).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: waiting.localId, providerAction: 'send' },
      });
    } finally {
      try { await activeReceiver?.close(); } finally { await f.close(); }
    }
  });

  it('keeps a second owner Agent input queued while the first runs for the guest', async () => {
    const f = await journey();
    try {
      await grantSharedCollectionAccess(f);
      const receiver = await registerCollectionPublisher(f);
      const ready = { deliveryState: 'provider', deliveryTiming: 'after_foreground_ready',
        foregroundState: 'ready', collectAfterMinutes: 0 };
      const serverId = await getOrCreateServerIdentityId();
      const persona = { serverId, sessionId: f.s2.id };
      const requesterForSession = () => createTurnRequester({
        sessionId: f.s2.id, ownAccountId: f.account.id, createdHere: true,
        readLastTypedSender: async () => null, didOthersWrite: async () => true, getServerIdentityId: () => serverId,
      });
      const readOriginal = (localId: string) => db.sessionPendingMessage.findUniqueOrThrow({
        where: { sessionId_localId: { sessionId: f.s2.id, localId } },
      });
      const asInput = (row: Awaited<ReturnType<typeof readOriginal>>) => {
        const content = row.content;
        if (content.t !== 'plain') throw new Error('Expected plain test fixture');
        const body = UserMessageSchema.parse(content.v);
        return UserMessageSchema.parse({
          ...body, localId: row.localId, inputAdmissionReceipt: row.inputAdmissionReceipt,
          actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({
            requestRef: row.localId, persona, messageRole: row.messageRole, inputAdmissionReceipt: row.inputAdmissionReceipt,
            inputAuthority: readSessionInputAuthority(body.meta, 'stored'), origin: null,
          }),
        });
      };
      const guestLocalId = await f.enqueueCollectionHttpInput(null, 'Guest input', { personAccountId: f.foreign.accountId });
      expect(await receiver.claimThroughSocket(ready)).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: guestLocalId },
      });
      const afterGuest = requesterForSession();
      expect(afterGuest.observe(asInput(await readOriginal(guestLocalId)))).toBe(true);
      expect(await resolveAcceptedPendingDelivery({ ...receiver, localId: guestLocalId })).toMatchObject({ ok: true, didResolve: true });

      const sent = await f.call('session.message.send', { sessionId: f.s2.id, message: 'Owner Agent opens the turn' });
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      const opening = (await f.pending(f.s2.id)).find(row => row.localId !== guestLocalId);
      if (!opening) throw new Error('Missing opening Agent input');
      expect(await receiver.claimThroughSocket(ready)).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: opening.localId, providerAction: 'send' },
      });
      const opener = asInput(opening);
      expect(opener.actionRequestAttributionV1?.requester).toBeFalsy();
      expect(afterGuest.observe(opener)).toBe(false);
      const prompt = { localId: opening.localId, text: opener.content.text, nobodyTyped: true as const,
        opensPendingDrain: true as const, actionRequestAttributionV1: opener.actionRequestAttributionV1 };
      const turnSession = { ownAccountId: f.account.id, getServerIdentityId: () => serverId };
      const requestedBy = await afterGuest.resolve(prompt);
      expect(requestedBy).toMatchObject({ requester: { serverId, accountId: f.foreign.accountId } });
      const togetherWithLocalId = readTogetherOpeningLocalId(prompt, opening.localId, requestedBy, turnSession);
      expect(togetherWithLocalId).toBeUndefined();
      const ownerHistory = requesterForSession();
      expect(ownerHistory.observe(opener)).toBe(false);
      const requestedByOwner = await ownerHistory.resolve(prompt);
      expect(requestedByOwner).toMatchObject({ requester: null });
      expect(readTogetherOpeningLocalId(prompt, opening.localId, requestedByOwner, turnSession)).toBe(opening.localId);
      await acceptTogetherOpening(receiver, opening.localId);

      const arriving = await f.call('session.message.send', { sessionId: f.s2.id, message: 'Another input from the owner Agent' });
      expect(arriving, JSON.stringify(arriving)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      const candidate = (await f.pending(f.s2.id)).find(row => row.localId !== guestLocalId && row.localId !== opening.localId);
      if (!candidate) throw new Error('Missing second Agent input');
      expect(candidate.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
      expect(samePendingCollectionRights(readPendingCollectionRights(opening.inputAdmissionReceipt),
        readPendingCollectionRights(candidate.inputAdmissionReceipt))).toBe(true);
      const active = await receiver.claimThroughSocket({ ...ready, foregroundState: 'active_steerable',
        ...(togetherWithLocalId ? { togetherWithLocalId } : {}) });
      expect(active).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_foreground_turn' });
      expect(await receiver.claimThroughSocket(ready)).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: candidate.localId, providerAction: 'send' },
      });
    } finally { await f.close(); }
  });

  it.each(['plain', 'e2ee'] as const)('keeps two %s peer originals queued across publisher restart until the first saved deadline', async (mode) => {
    const f = await journey(mode);
    try {
      const expectedContent = mode === 'e2ee' ? await f.enqueueEncryptedCollectionOriginal() : { t: 'plain' };
      if (mode === 'plain') {
        const sent = await f.call('session.message.send', { sessionId: f.s2.id, message: 'Ordinary peer report' });
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      }
      const [original] = await f.pending(f.s2.id);
      if (!original) throw new Error('Missing admission');
      expect(original.content).toMatchObject(expectedContent);
      const stored = await f.pending(f.s2.id);
      const collectUntilMs = original.createdAt.getTime() + 120_000;
      const claimOptions = { collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      const receiver = await registerCollectionPublisher(f);
      const before = await db.session.findUniqueOrThrow({ where: { id: f.s2.id },
        select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true } });
      const now = vi.spyOn(Date, 'now').mockReturnValue(collectUntilMs - 90_000);
      const { result: waiting, summary } = await captureSqlTelemetry(() =>
        materializeNextPendingMessage({ ...receiver, ...claimOptions }));
      expect(waiting, JSON.stringify({
        receipt: original.inputAdmissionReceipt, admissions: f.admissions,
        featureDiscovery: f.requests.find(request => request.path === '/v1/features'),
      })).toMatchObject({ ok: true, didMaterialize: false, ...before,
        deferredReason: 'collecting_session_messages', collectUntilMs, collectionWaitMs: 90_000 });
      expect(summary?.txCount).toBe(1);
      const pendingReads = summary?.sqlFingerprints?.filter(statement => statement.verb === 'SELECT'
        && statement.table === 'SessionPendingMessage');
      expect(pendingReads?.reduce((count, statement) => count + statement.count, 0), JSON.stringify(summary)).toBe(1);
      expect(summary?.sqlFingerprints?.filter(statement => statement.verb === 'UPDATE'
        || statement.verb === 'INSERT' || statement.verb === 'DELETE')).toEqual([]);
      expect(await f.pending(f.s2.id)).toEqual(stored);

      now.mockRestore();
      if (mode === 'e2ee') await f.enqueueEncryptedCollectionOriginal();
      else expect(await f.call('session.message.send', { sessionId: f.s2.id, message: 'Second peer report' })).toMatchObject({
        ok: true, result: { status: 'accepted' },
      });
      const [, second] = await f.pending(f.s2.id);
      if (!second?.localId) throw new Error('Missing second original before restart');
      const restarted = await registerCollectionPublisher(f);
      const resumedClock = vi.spyOn(Date, 'now').mockReturnValue(collectUntilMs - 1);
      expect(await restarted.claimThroughSocket(claimOptions)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'collecting_session_messages', collectUntilMs, collectionWaitMs: 1,
      });
      resumedClock.mockReturnValue(collectUntilMs);
      const ack = await restarted.claimThroughSocket(claimOptions);
      expect(ack).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: original.localId, content: expectedContent },
        collectionSuccessorLocalId: second.localId,
      });
      if (!original.localId) throw new Error('Missing first original');
      expect(await restarted.claimThroughSocket({ ...claimOptions, collectAfterMinutes: 0, retainedContext: {
        localIds: [original.localId], collectedSessionMessageLocalIds: [original.localId], collectionExpectedLocalId: second.localId,
      } })).toMatchObject({ ok: true, didMaterialize: true, message: { localId: second.localId } });
      expect(JSON.stringify(ack)).not.toContain('mayWait');
      expect(JSON.stringify(ack)).not.toContain('collectionAccountId');
    } finally {
      await f.close();
    }
  });

  it.each([2, 20])('uses one Pending row and one ordered claim per original across %i peer arrivals', async originalCount => {
    const f = await journey();
    try {
      const queuedIds: string[] = [];
      for (let index = 0; index < originalCount; index += 1) {
        const { result: localId, summary } = await captureSqlTelemetry(() =>
          f.enqueueCollectionHttpInput(f.s1, `Peer report ${index + 1}`));
        const inserts = summary?.sqlFingerprints?.filter(statement => statement.table === 'SessionPendingMessage'
          && statement.verb === 'INSERT');
        expect(inserts?.reduce((count, statement) => count + statement.count, 0), JSON.stringify(summary)).toBe(1);
        queuedIds.push(localId);
      }
      const [oldest] = await f.pending(f.s2.id);
      if (!oldest) throw new Error('Missing saved originals');
      const collectUntilMs = oldest.createdAt.getTime() + 120_000;
      const receiver = await registerCollectionPublisher(f);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(collectUntilMs - 1);
      const claimOptions = { collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      const { result: waiting, summary } = await captureSqlTelemetry(() =>
        materializeNextPendingMessage({ ...receiver, ...claimOptions }));
      expect(waiting).toMatchObject({ ok: true, didMaterialize: false, collectUntilMs,
        deferredReason: 'collecting_session_messages' });
      const reads = summary?.sqlFingerprints?.filter(statement => statement.table === 'SessionPendingMessage'
        && statement.verb === 'SELECT');
      expect(reads?.reduce((count, statement) => count + statement.count, 0), JSON.stringify(summary)).toBe(1);
      expect(summary?.sqlFingerprints?.filter(statement => statement.verb === 'UPDATE'
        || statement.verb === 'INSERT' || statement.verb === 'DELETE')).toEqual([]);

      clock.mockReturnValue(collectUntilMs);
      const retained: string[] = [];
      for (const [index, localId] of queuedIds.entries()) {
        const claim = await receiver.claimThroughSocket(index === 0 ? claimOptions : { ...claimOptions, collectAfterMinutes: 0,
          retainedContext: { localIds: retained, collectedSessionMessageLocalIds: retained, collectionExpectedLocalId: localId },
        });
        expect(claim).toMatchObject({ ok: true, didMaterialize: true, message: { localId } });
        const nextId = queuedIds[index + 1];
        if (nextId) expect(claim).toMatchObject({ collectionSuccessorLocalId: nextId });
        else expect(claim).not.toHaveProperty('collectionSuccessorLocalId');
        retained.push(localId);
      }
      for (const localId of retained) {
        expect(await resolveAcceptedPendingDelivery({ ...receiver, localId })).toMatchObject({ ok: true, didResolve: true });
        expect(await resolveAcceptedPendingDelivery({ ...receiver, localId })).toMatchObject({ ok: true, didResolve: false });
      }
      expect(await receiver.claimThroughSocket({ ...claimOptions, collectAfterMinutes: 0 })).toMatchObject({
        ok: true, didMaterialize: false,
      });
    } finally {
      await f.close();
    }
  });

  it('keeps a marked peer input from reopening an untimed account quota wait', async () => {
    const f = await journey();
    try {
      const sessionId = f.s2.id;
      const occurredAt = Date.now() - 1;
      await db.session.update({ where: { id: sessionId }, data: { lastRuntimeIssue: JSON.stringify({
        v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', occurredAt,
        agentId: 'claude',
        usageLimit: {
          v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'manual',
          connectedService: { serviceId: 'happier.agent.claude/anthropic', profileId: 'selected-profile', groupId: null },
        },
      }) } });
      await db.sessionUsageLimitWait.create({ data: {
        sessionId, accountId: f.account.id, armed: true, intentRevision: 1, dueAtMs: null,
      } });

      const sent = await f.call('session.message.send', { sessionId, message: 'A peer update during quota wait' });
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      const [original] = await f.pending(sessionId);
      if (!original) throw new Error('Missing admission');
      expect(original.createdAt.getTime()).toBeGreaterThan(occurredAt);
      expect(original.inputAdmissionReceipt).toMatchObject({ mayWait: true, collectionAccountId: f.account.id });
      expect(original.inputAdmissionReceipt).not.toHaveProperty('verifiedPresentUser');
      const receiver = await registerCollectionPublisher(f);
      const claimOptions = { collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;

      expect(await receiver.claimThroughSocket(claimOptions)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset',
      });
      vi.spyOn(Date, 'now').mockReturnValue(original.createdAt.getTime() + 120_000);
      expect(await receiver.claimThroughSocket(claimOptions)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset',
      });
      expect(await f.pending(sessionId)).toEqual([original]);
    } finally {
      await f.close();
    }
  });

  it('releases the queue with its existing Send now and pins the same-rights next original', async () => {
    const f = await journey();
    try {
      for (const message of ['First report', 'Second report']) {
        await f.enqueueCollectionHttpInput(f.s1, message);
      }
      await grantSharedCollectionAccess(f);
      await f.enqueueCollectionHttpInput(f.foreign, 'Another Account');
      const [first, second, another] = await f.pending(f.s2.id);
      if (!first?.localId || !second?.localId || !another?.localId) throw new Error('Missing original admissions');
      const receiver = await registerCollectionPublisher(f);
      const claimOptions = { ...receiver, collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'collecting_session_messages',
      });
      expect(await updatePendingRequestedAction({ actorUserId: receiver.actorUserId, sessionId: receiver.sessionId,
        localId: first.localId, requestedAction: { v: 1, kind: 'send_now' },
        authentication: { authority: 'present_user', env: process.env, authenticationEvidence: undefined },
      })).toMatchObject({ ok: true });
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: first.localId }, collectionSuccessorLocalId: second.localId,
      });
      const retained = { localIds: [first.localId], collectedSessionMessageLocalIds: [first.localId] };
      const continueCollection = { ...claimOptions, collectAfterMinutes: 0,
        retainedContext: { ...retained, collectionExpectedLocalId: second.localId } };
      // The exact advertised original may cease to be next before its claim.
      await db.sessionPendingMessage.update({ where: { id: another.id }, data: { position: second.position - 1 } });
      expect(await materializeNextPendingMessage(continueCollection)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'waiting_for_predecessor',
      });
      // Knowledge of the other local ID cannot turn it into admitted context with the first Account.
      expect(await materializeNextPendingMessage({ ...continueCollection,
        retainedContext: { ...retained, collectionExpectedLocalId: another.localId } })).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'waiting_for_predecessor',
      });
      await db.sessionPendingMessage.update({ where: { id: another.id }, data: { position: another.position } });
      const joined = await materializeNextPendingMessage(continueCollection);
      expect(joined).toMatchObject({ ok: true, didMaterialize: true, message: { localId: second.localId } });
      expect(joined).not.toHaveProperty('collectionSuccessorLocalId');
      for (const localId of [first.localId, second.localId]) {
        expect(await resolveAcceptedPendingDelivery({ ...receiver, localId })).toMatchObject({ ok: true, didResolve: true });
      }
      expect(await materializeNextPendingMessage({ ...claimOptions, collectAfterMinutes: 0 })).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: another.localId },
      });
    } finally {
      await f.close();
    }
  });

  it('opens first for a person whose rights differ from the waiting agent and releases the ordered collection next', async () => {
    const f = await journey();
    try {
      await grantSharedCollectionAccess(f);
      await f.enqueueCollectionHttpInput(f.foreign, 'First foreign report');
      await f.enqueueCollectionHttpInput(f.foreign, 'Second foreign report');
      const receiver = await registerCollectionPublisher(f);
      const claimOptions = { ...receiver, collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'collecting_session_messages',
      });
      await f.enqueueCollectionHttpInput(null, 'Person message');
      const [first, second, person] = await f.pending(f.s2.id);
      if (!first?.localId || !second?.localId || !person?.localId) throw new Error('Missing original admissions');
      const claimed = await materializeNextPendingMessage(claimOptions);
      expect(claimed).toMatchObject({ ok: true, didMaterialize: true, collectionReleased: true,
        message: { localId: person.localId } });
      expect(claimed).not.toHaveProperty('collectionSuccessorLocalId');
      const secondPersonLocalId = await f.enqueueCollectionHttpInput(null, 'Second person message during the open turn');
      expect(await resolveAcceptedPendingDelivery({ ...receiver, localId: person.localId }))
        .toMatchObject({ ok: true, didResolve: true });
      const continueCollection = { ...claimOptions, collectAfterMinutes: 0 };
      expect(await materializeNextPendingMessage(continueCollection))
        .toMatchObject({ ok: true, didMaterialize: true, collectionSuccessorLocalId: second.localId,
          message: { localId: first.localId } });
      const joined = await materializeNextPendingMessage({ ...continueCollection, retainedContext: {
        localIds: [first.localId], collectedSessionMessageLocalIds: [first.localId], collectionExpectedLocalId: second.localId,
      } });
      expect(joined).toMatchObject({ ok: true, didMaterialize: true, message: { localId: second.localId } });
      expect(joined).not.toHaveProperty('collectionSuccessorLocalId');
      for (const localId of [first.localId, second.localId]) {
        expect(await resolveAcceptedPendingDelivery({ ...receiver, localId })).toMatchObject({ ok: true, didResolve: true });
      }
      expect(await materializeNextPendingMessage(claimOptions))
        .toMatchObject({ ok: true, didMaterialize: true, message: { localId: secondPersonLocalId } });
    } finally { await f.close(); }
  });

  it.each(['quiet Follow', 'another Account', 'quiet Follow set by another Account'] as const)('collects two same-Account Actions across %s only when it is quiet context', async gap => {
    const f = await journey();
    try {
      const sessionId = f.s2.id;
      const secondSender = await f.createSession(f.m1);
      const receiver = await registerCollectionPublisher(f);
      const options = { collectAfterMinutes: 1, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      expect(await f.call('session.message.send', { sessionId, message: 'First peer report' }))
        .toMatchObject({ ok: true, result: { status: 'accepted' } });
      if (gap !== 'another Account') {
        const configuredByColleague = gap === 'quiet Follow set by another Account';
        const source = configuredByColleague ? f.foreign : await f.createSession(f.m1);
        if (configuredByColleague) {
          await grantSharedCollectionAccess(f);
          await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: source.id,
            createdByAccountId: f.foreign.accountId, accountId: f.account.id, accessLevel: 'view', canApprovePermissions: false } });
        }
        const authentication = createPresentUserSessionAccessAuthentication();
        expect(await setSessionFollowSource({ accountId: source.accountId, sourceSessionId: source.id,
          destinationSessionId: sessionId, policy: { preset: 'quiet' }, authentication })).toMatchObject({ ok: true });
        const localId = crypto.randomUUID();

        await db.sessionMessage.create({ data: { sessionId: source.id, localId, seq: 1,
          messageRole: 'event',
          content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: localId,
            data: { type: 'worker-report', summary: 'Quiet Follow update' } } } },
          transcriptObservationProvenance: { kind: 'non_dependent', source: 'external' } } });
        await db.session.update({ where: { id: source.id }, data: { seq: 1 } });
        await f.dispatchReceiverFollow(source.id);
      } else {
        await grantSharedCollectionAccess(f);
        await f.enqueueCollectionHttpInput(f.foreign, 'Another Account report');
      }
      expect(await f.callFrom(secondSender.id, 'session.message.send', { sessionId, message: 'Second peer report' }))
        .toMatchObject({ ok: true, result: { status: 'accepted' } });
      const originals = (await f.pending(sessionId)).sort((a, b) => a.position - b.position);
      expect(originals).toHaveLength(3);
      const [first, middle, last] = originals;
      if (!first?.localId || !middle?.localId || !last?.localId) throw new Error('Missing original admissions');
      expect(first.inputAdmissionReceipt).toMatchObject({ mayWait: true });
      expect(last.inputAdmissionReceipt).toMatchObject({ mayWait: true });
      if (gap !== 'another Account') {
        expect(middle.inputAdmissionReceipt).toMatchObject({ followDeliveryV1: { delivery: 'next_turn' } });
        if (gap === 'quiet Follow set by another Account') {
          expect(middle.inputAdmissionReceipt).toMatchObject({ followSetByAnotherPerson: true });
        }
      }
      const deadline = first.createdAt.getTime() + 60_000;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(deadline - 40_000);
      expect(await receiver.claimThroughSocket(options)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'collecting_session_messages', collectUntilMs: deadline,
      });
      clock.mockReturnValue(deadline);
      const claim = await receiver.claimThroughSocket(options);
      if (gap !== 'quiet Follow') {
        expect(claim).toMatchObject({ ok: true, didMaterialize: true, message: { localId: first.localId } });
        expect(claim).not.toHaveProperty('collectionSuccessorLocalId');
        return;
      }
      expect(claim).toMatchObject({ ok: true, didMaterialize: true, collectionReleased: true, message: { localId: middle.localId } });
      expect(claim).not.toHaveProperty('collectionSuccessorLocalId');
      const released = { ...options, collectAfterMinutes: 0 };
      const quiet = { localIds: [middle.localId] };
      expect(await receiver.claimThroughSocket({ ...released, retainedContext: quiet })).toMatchObject({
        ok: true, didMaterialize: true, collectionSuccessorLocalId: last.localId, message: { localId: first.localId },
      });
      const retained = { localIds: [middle.localId, first.localId], collectedSessionMessageLocalIds: [first.localId],
        collectionExpectedLocalId: last.localId };
      const tail = await receiver.claimThroughSocket({ ...released, retainedContext: retained });
      expect(tail).toMatchObject({ ok: true, didMaterialize: true, message: { localId: last.localId } });
      expect(tail).not.toHaveProperty('collectionSuccessorLocalId');
      expect((await f.pending(sessionId)).sort((a, b) => a.position - b.position)
        .map(row => ({ localId: row.localId, position: row.position, deliveryState: row.deliveryState })))
        .toEqual(originals.map(({ localId, position }) => ({ localId, position, deliveryState: 'delivering' })));
    } finally {
      await f.close();
    }
  });

  it('releases an expired collection into consecutive turns for two different Accounts', async () => {
    const f = await journey();
    try {
      await grantSharedCollectionAccess(f);
      await f.enqueueCollectionHttpInput(f.s1, 'First Account');
      await f.enqueueCollectionHttpInput(f.foreign, 'Second Account');
      const [first, second] = await f.pending(f.s2.id);
      if (!first?.localId || !second?.localId) throw new Error('Missing original admissions');
      const receiver = await registerCollectionPublisher(f);
      const claimOptions = { ...receiver, collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      vi.spyOn(Date, 'now').mockReturnValue(first.createdAt.getTime() + 120_000);
      const released = await materializeNextPendingMessage(claimOptions);
      expect(released).toMatchObject({ ok: true, didMaterialize: true, collectionReleased: true,
        message: { localId: first.localId } });
      expect(released).not.toHaveProperty('collectionSuccessorLocalId');
      expect(await resolveAcceptedPendingDelivery({ ...receiver, localId: first.localId })).toMatchObject({
        ok: true, didResolve: true,
      });
      const tail = await materializeNextPendingMessage({ ...claimOptions, collectAfterMinutes: 0 });
      expect(tail).toMatchObject({ ok: true, didMaterialize: true, message: { localId: second.localId } });
      expect(tail).not.toHaveProperty('collectionReleased');
    } finally {
      await f.close();
    }
  });

  it('projects occupied managed places from the existing runtime detail query set', async () => {
    const f = await journey('plain', { sameMachine: false, allowAgentSend: true });
    try {
      expect(await setSessionManager({
        accountId: f.account.id, sessionId: f.s2.id, managerSessionId: f.s1.id,
        expectedManagerSessionId: null, authentication: createPresentUserSessionAccessAuthentication(),
      })).toMatchObject({ ok: true });
      const helper = await registerCollectionPublisher(f);
      expect(await f.call('session.message.send', { sessionId: helper.sessionId, message: 'Check the index' }))
        .toMatchObject({ ok: true, result: { status: 'accepted' } });
      const request = {
        method: 'GET' as const,
        url: `/v2/sessions/${f.s1.id}?projection=runtime-snapshot`,
        headers: {
          authorization: `Bearer ${f.sourceHost.credentials.token}`,
          ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        },
      };
      const ordinary = await captureSqlTelemetry(() => f.app.inject(request));
      const capacity = await captureSqlTelemetry(() => f.app.inject({
        ...request, headers: { ...request.headers, 'x-happier-managed-session-capacity': '1' },
      }));
      expect(ordinary.result.statusCode).toBe(200);
      expect(capacity.result.statusCode).toBe(200);
      expect(ordinary.result.json().session).not.toHaveProperty('managedSessionCapacity');
      expect(capacity.result.json().session).toMatchObject({
        managedSessions: { working: 0 },
        managedSessionCapacity: { [helper.sessionId]: true },
      });
      expect(ordinary.summary?.sqlCount).toBeGreaterThan(0);
      expect(capacity.summary).toMatchObject({
        sqlCount: ordinary.summary!.sqlCount,
        ormCount: ordinary.summary!.ormCount,
        txCount: ordinary.summary!.txCount,
      });
    } finally { await f.close(); }
  });

  it.each(['competing sends', 'working helper', 'person sends', 'lost publisher', 'start races send', 'parallel reply waits'])('admits a managed follow-up only with a free place (%s)', async (scenario) => {
    const limit = scenario === 'parallel reply waits' ? 2 : 1;
    const f = await journey('plain', { sameMachine: false, allowAgentSend: true, workLimit: limit });
    const close: Array<() => void | Promise<void>> = [];
    try {
      const sibling = await f.createSession(f.m2);
      const third = scenario === 'competing sends' ? await f.createSession(f.m2) : undefined;
      for (const helper of [f.s2, sibling, ...(third ? [third] : [])]) {
        expect(await setSessionManager({
          accountId: f.account.id, sessionId: helper.id, managerSessionId: f.s1.id,
          expectedManagerSessionId: null, authentication: createPresentUserSessionAccessAuthentication(),
        })).toMatchObject({ ok: true });
      }
      const lead = await registerCollectionPublisher(f, true);
      const resting = await registerCollectionPublisher(f);
      const working = await registerCollectionPublisher(f, false, sibling.id);

      async function startTurn(publisher: typeof lead, localId: string) {
        expect(await publisher.claimThroughSocket(readyForPending)).toMatchObject({
          ok: true, didMaterialize: true, message: { localId },
        });
        return await runTurn(publisher, { localId });
      }

      async function runTurn(publisher: typeof lead, input: Pick<UserMessage, 'localId'>) {
        const turn = firstActTurn(publisher, input);
        close.push(turn.close);
        await turn.start();
        expect(await resolveAcceptedPendingDelivery({
          ...publisher, localId: turn.inputId, acceptedTurn: { kind: 'newTurn', turnId: turn.turnId },
        })).toMatchObject({ ok: true, didResolve: true });
        return turn;
      }

      const previous = await startTurn(resting, await f.enqueueCollectionHttpInput(null, 'Check the first page'));
      await previous.finish();
      const occupied = await startTurn(working, await f.enqueueCollectionHttpInput(null, 'Check the second page', { target: sibling }));
      if (third) {
        const last = await registerCollectionPublisher(f, false, third.id);
        const initial = await startTurn(last, await f.enqueueCollectionHttpInput(null, 'Check the third page', { target: third }));
        await initial.finish();
      }
      const alreadyResting = Boolean(third) || scenario === 'lost publisher'
        || scenario === 'start races send' || scenario === 'parallel reply waits';
      if (alreadyResting) await occupied.finish();
      const sending = await startTurn(lead, await f.enqueueCollectionHttpInput(null, 'Check the schedule', { reverse: true }));
      const readWork = () => inTx(tx => readManagedSessionWorkInTx(tx, f.s1.id, Date.now()));
      expect(await readWork()).toEqual(new Map([[resting.sessionId, false], [working.sessionId, !alreadyResting],
        ...(third ? [[third.id, false] as const] : [])]));

      const { seq } = await db.sessionMessage.findUniqueOrThrow({
        where: { sessionId_localId: { sessionId: lead.sessionId, localId: sending.inputId } }, select: { seq: true },
      });
      const leadClient = await connectFirstActAgent(f, lead);
      close.push(leadClient.close);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const daemon = await f.sourceDaemon(scenario === 'start races send' ? async operation => {
        if (operation.actionId !== 'session.message.send') return;
        entered.resolve();
        await release.promise;
      } : undefined);
      close.push(daemon.close);
      const accountSettings = AccountSettingsSchema.parse({
        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'session.message.send': ['agent'] } },
      });
      const metadata = writeSessionWorkCapacityLimitV1ToMetadata(createTestMetadata({ machineId: f.m1.id,
        permissionMode: 'default', startedBy: 'daemon', sessionDirectoryV1: { v: 1, kind: 'managed' } }), limit);
      const runtime = createHappierMcpToolExecutor({
        sessionId: lead.sessionId, getServerBinding: () => f.sourceHost,
        rpcHandlerManager: leadClient.client.rpcHandlerManager,
        updateMetadata: leadClient.client.updateMetadata.bind(leadClient.client),
        getMetadataSnapshot: () => metadata,
        getCurrentSessionLocation: () => ({ machineId: f.m1.id, path: metadata.path, host: metadata.host }),
        getPermissionMode: () => 'default',
        getWorkDepth: () => 0, getHostTurnWorkDepth: () => 0,
        getServerFeaturesSnapshot: () => leadClient.client.getServerFeaturesSnapshot(),
        readManagedSessionWorkCapacity: (signal: AbortSignal | undefined) => leadClient.client.readManagedSessionWorkCapacity(signal),
        readActiveExecutionRunCount: () => 0,
        getActiveTurnAdmissionWitness: () => ({
          turnId: sending.turnId, inputId: sending.inputId, userMessageSeq: seq, userMessageSeqs: [seq],
          workDepth: 0, callerPermissionMode: 'default',
          agentStartCaller: { kind: 'session', sessionId: lead.sessionId, starterDepth: 0, turnDepth: 0 },
          causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        }),
      }, { credentials: f.sourceHost.credentials, sessionInputVia: 'mcp', accountSettings, isCredentialCurrent: () => true });
      const call = (actionId: string, input: Record<string, unknown>, signal?: AbortSignal) => runWithServerHttpBaseUrl(f.serverHttpBaseUrl,
        () => runtime.executeTool({ toolName: 'action_execute', args: { actionId, input }, signal }));
      const refusal = { ok: false, errorCode: 'work_capacity_exhausted' } as const;
      const messageRefusal = { ...refusal, error: readWorkflowOperationProblemCopyV1(refusal.errorCode).text };
      const expectStartRefused = async () => {
        const outcome = await call('execution.run.start', {
          sessionId: lead.sessionId, intent: 'task',
          backendTarget: { kind: 'backend', backendId: 'codex' }, instructions: 'Check the index.',
          modelId: 'gpt-5.2', connectedServices: { v: 2, bindingsByServiceId: {} },
          permissionMode: 'default', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
          waitForCompletion: true,
        });
        expect(outcome, JSON.stringify(outcome)).toMatchObject(refusal);
      };
      const message = 'Please check the cover as well';
      const send = (sessionId = resting.sessionId, text = message) => call('session.message.send', { sessionId, message: text });
      if (third) {
        const targets = [resting.sessionId, working.sessionId, third.id];
        const attempts = await Promise.all(targets.map(id => send(id)));
        const accepted = attempts.filter((result: { ok: boolean }) => result.ok);
        expect.soft(accepted).toHaveLength(1);
        for (const attempt of attempts.filter((result: { ok: boolean }) => !result.ok)) expect.soft(attempt).toMatchObject(messageRefusal);
        const pending = await Promise.all(targets.map(id => f.pending(id)));
        expect.soft(pending.map(rows => rows.length)).toEqual(attempts.map((result: { ok: boolean }) => result.ok ? 1 : 0));
        if (accepted.length !== 1) return;
        expect(await leadClient.client.readWorkingManagedSessionCount()).toBe(0);
        await expectStartRefused();
        return;
      }
      if (scenario === 'person sends') {
        expect(await f.sendOwnerMessage(message)).toMatchObject({ ok: true });
        expect(await f.pending(resting.sessionId)).toHaveLength(1);
        return;
      }
      if (scenario === 'lost publisher') {
        expect(await send(working.sessionId)).toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(await send()).toMatchObject(messageRefusal);
        const { lastActiveAt } = await db.session.findUniqueOrThrow({
          where: { id: working.sessionId }, select: { lastActiveAt: true },
        });
        await expireSessionPublisherCandidates({ candidates: [{ sessionId: working.sessionId, observedFence: lastActiveAt }] });
        expect(await db.session.findUnique({ where: { id: working.sessionId }, select: { active: true } }))
          .toEqual({ active: false });
        expect(await f.pending(working.sessionId)).toHaveLength(1);
        expect(await send()).toMatchObject({ ok: true, result: { status: 'accepted' } });
        return;
      }
      if (scenario === 'start races send') {
        let launched = false;
        leadClient.client.rpcHandlerManager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_START, async () => {
          launched = true;
          return { ok: false, errorCode: 'unsupported', error: 'The competing start reached the provider' };
        });
        const attempt = send();
        try {
          expect(await Promise.race([entered.promise.then(() => 'entered'), attempt])).toBe('entered');
          expect(await f.pending(resting.sessionId)).toEqual([]);
          try {
            await expectStartRefused();
          } finally {
            expect.soft(launched).toBe(false);
          }
        } finally {
          release.resolve();
          expect(await attempt).toMatchObject({ ok: true, result: { status: 'accepted' } });
        }
        expect(await f.pending(resting.sessionId)).toHaveLength(1);
        return;
      }
      if (scenario === 'parallel reply waits') {
        const abort = new AbortController();
        const targetIds = [resting.sessionId, working.sessionId];
        const bothQueued = f.waitForPendingAdmissions(targetIds);
        const attempts = targetIds.map(sessionId =>
          call('session.message.send', { sessionId, message, reply: 'wait' }, abort.signal));
        try {
          expect(await Promise.race([bothQueued.then(() => 'queued while both wait'), ...attempts])).toBe('queued while both wait');
          const pending = await Promise.all(targetIds.map(sessionId => f.pending(sessionId)));
          expect(pending.map(rows => rows.length)).toEqual([1, 1]);
        } finally {
          abort.abort();
          await Promise.allSettled(attempts);
        }
        return;
      }
      const rejected = await send();
      expect.soft(rejected).toMatchObject(messageRefusal);
      expect.soft(await f.pending(resting.sessionId)).toEqual([]);
      expect.soft(await resting.claimThroughSocket(readyForPending)).toMatchObject({ ok: true, didMaterialize: false });
      if (rejected.ok || rejected.errorCode !== refusal.errorCode) return;

      expect(await send(working.sessionId)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      const [next] = await f.pending(working.sessionId);
      if (!next?.localId) throw new Error('The accepted follow-up did not reach Pending.');
      await occupied.finish();
      const followUp = await startTurn(working, next.localId);
      await followUp.finish();
      expect(await readWork()).toEqual(new Map([[resting.sessionId, false], [working.sessionId, false]]));
      expect(await send()).toMatchObject({ ok: true, result: { status: 'accepted' } });
      const receiver = await connectFirstActAgent(f, resting);
      close.push(receiver.close);
      expect((await receiver.claim()).claim).toMatchObject({ ok: true, didMaterialize: true });
      expect(receiver.messages).toEqual([expect.objectContaining({ content: { type: 'text', text: message } })]);
      await runTurn(resting, receiver.messages[0]!);
      expect(await readWork()).toEqual(new Map([[resting.sessionId, true], [working.sessionId, false]]));
      await expectStartRefused();
      expect(await resting.claimThroughSocket(readyForPending)).toMatchObject({ ok: true, didMaterialize: false });
    } finally {
      try {
        for (const dispose of close.reverse()) await dispose();
      } finally { await f.close(); }
    }
  });

  it.each(['next turn', 'running turn', 'muted'] as const)('delivers an urgent peer input (%s)', async mode => {
    const f = await journey('plain', { sameMachine: false, allowAgentSend: true });
    const close: Array<() => void | Promise<void>> = [];
    try {
      const source = await registerCollectionPublisher(f, true);
      const destination = await registerCollectionPublisher(f);
      const openTurn = async (publisher: typeof source, text: string, reverse?: true) => {
        const localId = await f.enqueueCollectionHttpInput(null, text, { reverse });
        expect(await publisher.claimThroughSocket(readyForPending)).toMatchObject({
          ok: true, didMaterialize: true, message: { localId, providerAction: 'send' },
        });
        const turn = firstActTurn(publisher, { localId });
        close.push(turn.close);
        await turn.start();
        expect(await resolveAcceptedPendingDelivery({
          ...publisher, localId, acceptedTurn: { kind: 'newTurn', turnId: turn.turnId },
        })).toMatchObject({ ok: true, didResolve: true });
        return turn;
      };
      const sending = await openTurn(source, 'Check the schedule', true);
      const { seq } = await db.sessionMessage.findUniqueOrThrow({
        where: { sessionId_localId: { sessionId: source.sessionId, localId: sending.inputId } },
        select: { seq: true },
      });
      const running = await openTurn(destination, 'Start working');
      const openingId = running.inputId;
      const receiver = await connectFirstActAgent(f, destination, 'published');
      close.push(receiver.close);
      const supported = mode === 'running turn';
      if (supported) {
        const sender = await connectFirstActAgent(f, source, 'published');
        close.push(sender.close);
        f.bindSourceReplyPublisher(sender.client);
      }
      let publication: Promise<void> | undefined;
      const publications = createNativeAgentSessionPublications({
        session: {
          updateAgentStateBestEffort(update: (state: AgentState) => AgentState) {
            publication = receiver.client.updateAgentState(update);
          },
        },
        signal: new AbortController().signal,
        isCurrent: () => true,
        supportsInFlightSteer: supported,
      });
      close.push(publications.dispose);
      publications.publishRuntimeSteerStatus(supported, supported, 'open');
      if (!publication) throw new Error('The receiver did not publish its input capability');
      await publication;

      if (mode === 'muted') {
        const token = await auth.createToken(f.account.id, undefined, {
          signIn: 'new', kind: 'account', authority: 'present_user',
        });
        const mute = await f.app.inject({
          method: 'PUT', url: `/v2/sessions/${destination.sessionId}/delivery-mutes`,
          headers: { authorization: `Bearer ${token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() },
          payload: { scope: { kind: 'sender_session', sessionId: source.sessionId } },
        });
        expect([mute.statusCode, mute.json()]).toEqual([200, { changed: true, disposition: 'muted' }]);
      }
      const requestedAction = { v: 1, kind: 'steer_now' } as const;
      const message = 'The schedule is ready';
      const sent = await f.sendForTurn({
        turnId: sending.turnId, inputId: sending.inputId, userMessageSeq: seq, userMessageSeqs: [seq],
      }, { sessionId: destination.sessionId, message, requestedAction, ...(supported ? { reply: 'return' } : {}) });
      if (mode === 'muted') {
        expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'rejected', code: 'session_input_muted' } });
        expect(await f.pending(destination.sessionId)).toEqual([]);
        return;
      }
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      const [waiting] = await f.pending(destination.sessionId);
      if (!waiting) throw new Error('Missing admitted input');
      expect(waiting.requestedAction).toEqual({ v: 1, kind: 'enqueue' });

      const claimed = await receiver.claim(supported ? openingId : undefined, 2);
      if (supported) {
        expect(claimed.claim, JSON.stringify(claimed)).toMatchObject({
          didMaterialize: true, message: { localId: waiting.localId, providerAction: 'steer' },
        });
        expect(receiver.messages).toEqual([expect.objectContaining({ localId: waiting.localId, content: { type: 'text', text: message } })]);
        return;
      }
      expect(claimed.claimInput).toMatchObject({ foregroundState: 'active_unsteerable' });
      expect(claimed.claim).toMatchObject({ didMaterialize: false, deferredReason: 'waiting_for_foreground_turn' });
      expect(receiver.messages).toEqual([]);
      expect(await f.sendOwnerMessage('Please pause', requestedAction)).toMatchObject({
        ok: false, admissionResult: { status: 'rejected', failureCause: { nativeErrorCode: 'steering_unavailable' } },
      });

      await running.finish();
      const next = await connectFirstActAgent(f, destination, 'published');
      close.push(next.close);
      const { messageQueue } = createPermissionModeQueueState({
        session: next.client, agentTargetKey: 'agent:happier.agent.codex/codex', initialPermissionMode: 'default',
      });
      expect((await next.claim(undefined, 2)).claim).toMatchObject({
        didMaterialize: true, message: { localId: waiting.localId, providerAction: 'send' },
      });
      const prompt = await messageQueue.waitForMessagesAndGetAsString(AbortSignal.abort());
      expect(prompt?.message).toMatchObject({ localId: waiting.localId, text: message });
      if (!prompt) throw new Error('The receiver Agent did not receive the next input');
      const delivered = firstActTurn(destination, prompt.message);
      close.push(delivered.close);
      await delivered.start();
      expect(await resolveAcceptedPendingDelivery({ ...destination, localId: waiting.localId,
        acceptedTurn: { kind: 'newTurn', turnId: delivered.turnId } })).toMatchObject({ ok: true, didResolve: true });
      await delivered.finish();
      expect(await destination.claimThroughSocket(readyForPending)).toMatchObject({
        ok: true, didMaterialize: false,
      });
      expect(await db.sessionMessage.count({ where: { sessionId: destination.sessionId, localId: waiting.localId } })).toBe(1);
    } finally {
      try {
        for (const dispose of close.reverse()) await dispose();
      } finally { await f.close(); }
    }
  });

  it('releases waiting originals when a peer says Steer now and leaves the urgent original as opener', async () => {
    const f = await journey();
    try {
      expect(await f.call('session.message.send', { sessionId: f.s2.id, message: 'A report' })).toMatchObject({
        ok: true, result: { status: 'accepted' },
      });
      const receiver = await registerCollectionPublisher(f);
      const claimOptions = { ...receiver, collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'collecting_session_messages',
      });
      const sent = await f.call('session.message.send', { sessionId: f.s2.id, message: 'Stop building that',
        requestedAction: { v: 1, kind: 'steer_now' } });
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      const [ordinary, urgent] = await f.pending(f.s2.id);
      if (!ordinary?.localId || !urgent?.localId) throw new Error('Missing queued originals');
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: true, collectionSuccessorLocalId: urgent.localId,
        message: { localId: ordinary.localId, providerAction: 'send' },
      });
      const claimedUrgent = await materializeNextPendingMessage({ ...claimOptions, collectAfterMinutes: 0,
        retainedContext: { localIds: [ordinary.localId], collectedSessionMessageLocalIds: [ordinary.localId],
          collectionExpectedLocalId: urgent.localId } });
      expect(claimedUrgent).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: urgent.localId, providerAction: 'send' },
      });
      expect(claimedUrgent).not.toHaveProperty('collectionSuccessorLocalId');
    } finally {
      await f.close();
    }
  });

  it('releases a held peer message when a person writes', async () => {
    const f = await journey();
    try {
      await f.enqueueCollectionHttpInput(f.s1, 'Peer report');
      const receiver = await registerCollectionPublisher(f);
      const claimOptions = { ...receiver, collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'collecting_session_messages',
      });
      await f.enqueueCollectionHttpInput(null, 'Person message');
      const [ordinary, urgent] = await f.pending(f.s2.id);
      if (!ordinary?.localId || !urgent?.localId) throw new Error('Missing queued originals');
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: true, collectionSuccessorLocalId: urgent.localId,
        message: { localId: ordinary.localId },
      });
      const claimedUrgent = await materializeNextPendingMessage({ ...claimOptions, collectAfterMinutes: 0,
        retainedContext: { localIds: [ordinary.localId], collectedSessionMessageLocalIds: [ordinary.localId],
          collectionExpectedLocalId: urgent.localId } });
      expect(claimedUrgent).toMatchObject({ ok: true, didMaterialize: true, message: { localId: urgent.localId } });
      expect(claimedUrgent).not.toHaveProperty('collectionSuccessorLocalId');
    } finally {
      await f.close();
    }
  });

  it.each(['wait', 'return'] as const)('releases an encrypted collection for a question whose reply mode is %s', async mode => {
    const f = await journey('e2ee');
    try {
      await f.enqueueEncryptedCollectionOriginal();
      const receiver = await registerCollectionPublisher(f);
      const claimOptions = { ...receiver, collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'collecting_session_messages',
      });
      const now = BigInt(Date.now());
      const sourceTurnId = 'asking-turn';
      await db.sessionTurn.create({ data: { sessionId: f.s1.id, turnId: sourceTurnId, status: 'in_progress',
        startedAt: now, updatedAt: now } });
      await f.enqueueEncryptedCollectionOriginal({ reply: { mode,
        sourceSession: { sourceSessionId: f.s1.id, sourceTurnId, via: 'action' } } });
      const [ordinary, question] = await f.pending(f.s2.id);
      if (!ordinary?.localId || !question?.localId) throw new Error('Missing queued original or question');
      expect(question.inputAdmissionReceipt).not.toHaveProperty('mayWait');
      expect(question.replyProgress).toMatchObject({ mode, disposition: 'observing' });
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: true, collectionSuccessorLocalId: question.localId,
        message: { localId: ordinary.localId },
      });
      const claimedQuestion = await materializeNextPendingMessage({ ...claimOptions, collectAfterMinutes: 0,
        retainedContext: { localIds: [ordinary.localId], collectedSessionMessageLocalIds: [ordinary.localId],
          collectionExpectedLocalId: question.localId } });
      expect(claimedQuestion).toMatchObject({ ok: true, didMaterialize: true, message: { localId: question.localId } });
      expect(claimedQuestion).not.toHaveProperty('collectionSuccessorLocalId');
    } finally {
      await f.close();
    }
  });

  it.each([
    { origin: 'session return', mode: undefined },
    { origin: 'Tell me when', mode: undefined },
    ...queueDrainModes.map(mode => ({ origin: 'active turn' as const, mode })),
  ].map(({ origin, mode }) => [mode ? `${origin} (${mode})` : origin, origin, mode] as const))(
    'delivers an answer from %s at the correct boundary', async (_label, origin, drainMode) => {
    const f = await journey();
    try {
      const mode = 'return';
      const sourceSession = { sourceSessionId: f.s1.id, sourceTurnId: 'asking-turn', via: 'action' } as const;
      const start = BigInt(Date.now());
      const humanOrigin = { sessionId: f.s1.id };
      let questionLocalId: string;
      if (origin !== 'Tell me when') {
        await db.sessionTurn.create({ data: { sessionId: f.s1.id, turnId: sourceSession.sourceTurnId,
          initiator: 'host', status: 'completed', startedAt: start, updatedAt: start, terminalAt: start } });
        const host = buildTrustedHostSessionInputAdmissionV1('agent');
        questionLocalId = await f.enqueueCollectionMachineInput({ t: 'plain', v: buildProtectedSessionInputTextRecordV1({
          text: 'Which day is the shop closed?',
          admission: { ...host, request: { ...host.request, sourceSession, replyIntent: { mode } } },
        }) }, { reply: { mode, sourceSession } });
      } else {
        const host = buildTrustedHostSessionInputAdmissionV1('cli');
        questionLocalId = await f.enqueueCollectionHttpInput(null, 'Which day is the shop closed?', {
          reply: { mode, humanOrigin },
          admission: { ...host, request: { ...host.request, replyIntent: { mode, humanOrigin } } },
        });
      }
      const claimOptions = { deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      const answering = await registerCollectionPublisher(f);
      expect(await materializeNextPendingMessage({ ...answering, ...claimOptions })).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: questionLocalId },
      });
      const acceptedTurnId = 'answering-turn';
      await db.sessionTurn.create({ data: { sessionId: f.s2.id, turnId: acceptedTurnId,
        status: 'in_progress', startedAt: start, updatedAt: start } });
      const claimed = await resolveAcceptedPendingDelivery({ ...answering, localId: questionLocalId,
        acceptedTurn: { kind: 'newTurn', turnId: acceptedTurnId } });
      expect(claimed).toMatchObject({ ok: true, didResolve: true });
      const input = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: {
        sessionId: f.s2.id, localId: questionLocalId,
      } } });
      await inTx(async tx => {
        const { seq } = await tx.session.update({ where: { id: f.s2.id }, data: { seq: { increment: 1 } }, select: { seq: true } });
        await tx.sessionMessage.create({ data: { sessionId: f.s2.id, seq, messageRole: 'agent',
          content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Sunday' } } } } });
        const transcriptAnchorsJson = JSON.stringify({ userMessageSeqs: [input.seq], startUserMessageSeq: input.seq,
          endSeqInclusive: seq, finalAssistantMessageSeq: seq });
        const turn = await tx.sessionTurn.update({ where: { sessionId_turnId: { sessionId: f.s2.id, turnId: acceptedTurnId } },
          data: { status: 'completed', terminalAt: start, transcriptAnchorsJson } });
        await projectSessionInputRepliesFromTurnInTx(tx, turn);
      });
      expect(await db.sessionMessage.findUniqueOrThrow({ where: { id: input.id }, select: { replyProgress: true } }))
        .toMatchObject({ replyProgress: { disposition: 'return_pending', outcome: { kind: 'answer' } } });

      const host = buildTrustedHostSessionInputAdmissionV1('agent');
      const receiving = await registerCollectionPublisher(f, true);
      if (drainMode) {
        const opener = await f.enqueueCollectionMachineInput({ t: 'plain', v: buildProtectedSessionInputTextRecordV1({
          text: 'Start working', admission: { ...host, request: { ...host.request,
            sourceSession: { sourceSessionId: f.s2.id, sourceTurnId: acceptedTurnId, via: 'action' },
          } },
        }) }, { reverse: true });
        expect(await receiving.claimThroughSocket(readyForPending)).toMatchObject({
          ok: true, didMaterialize: true, message: { localId: opener },
        });
        const openedTurnId = await acceptTogetherOpening(receiving, opener);
        const returnedLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: f.s2.id, localId: questionLocalId, acceptedTurnId });
        await f.enqueueCollectionMachineInput({ t: 'plain', v: buildProtectedSessionInputTextRecordV1({
          text: 'Sunday', admission: { ...host, request: { ...host.request, returnedAnswer: {
            requestSessionId: f.s2.id, requestLocalId: questionLocalId, senderSessionId: f.s2.id, outcome: 'answer', delivery: 'wake',
          } } },
        }) }, { localId: returnedLocalId, reverse: true });
        const returned = await db.sessionPendingMessage.findUniqueOrThrow({ where: {
          sessionId_localId: { sessionId: f.s1.id, localId: returnedLocalId },
        } });
        expect(returned.inputAdmissionReceipt).not.toHaveProperty('mayWait');
        const activeReceiver = await connectActivePendingReceiver(f, receiving, drainMode, openedTurnId);
        try {
          expect(await activeReceiver.claim(opener, new AbortController().signal)).toMatchObject({
            ok: true, didMaterialize: false, deferredReason: 'waiting_for_foreground_turn',
          });
        } finally { await activeReceiver.close(); }
        expect(await receiving.claimThroughSocket(readyForPending)).toMatchObject({
          ok: true, didMaterialize: true, message: { localId: returnedLocalId, providerAction: 'send' },
        });
        return;
      }
      const ordinary = await f.enqueueCollectionMachineInput({ t: 'plain', v: buildProtectedSessionInputTextRecordV1({
        text: 'The map is ready', admission: { ...host, request: { ...host.request,
          sourceSession: { sourceSessionId: f.s2.id, sourceTurnId: acceptedTurnId, via: 'action' },
        } },
      }) }, { reverse: true });
      const collecting = { ...receiving, ...claimOptions, collectAfterMinutes: 2 } as const;
      expect(await materializeNextPendingMessage(collecting)).toMatchObject({
        ok: true, didMaterialize: false, deferredReason: 'collecting_session_messages',
      });
      const returnedLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: f.s2.id, localId: questionLocalId, acceptedTurnId });
      await f.enqueueCollectionMachineInput({ t: 'plain', v: buildProtectedSessionInputTextRecordV1({
        text: 'Sunday', admission: { ...host, request: { ...host.request, returnedAnswer: {
          requestSessionId: f.s2.id, requestLocalId: questionLocalId, senderSessionId: f.s2.id, outcome: 'answer', delivery: 'wake',
        } } },
      }) }, { localId: returnedLocalId, reverse: true });
      const returned = await db.sessionPendingMessage.findUniqueOrThrow({ where: {
        sessionId_localId: { sessionId: f.s1.id, localId: returnedLocalId },
      } });
      expect(returned.inputAdmissionReceipt).not.toHaveProperty('mayWait');
      expect(await materializeNextPendingMessage(collecting)).toMatchObject({
        ok: true, didMaterialize: true, collectionSuccessorLocalId: returnedLocalId, message: { localId: ordinary },
      });
      const claimedAnswer = await materializeNextPendingMessage({ ...collecting, collectAfterMinutes: 0,
        retainedContext: { localIds: [ordinary], collectedSessionMessageLocalIds: [ordinary], collectionExpectedLocalId: returnedLocalId } });
      expect(claimedAnswer).toMatchObject({ ok: true, didMaterialize: true, message: { localId: returnedLocalId } });
      expect(claimedAnswer).not.toHaveProperty('collectionSuccessorLocalId');
    } finally {
      await f.close();
    }
  });

  it.each([
    ...queueDrainModes.map(mode => ({ status: 'completed' as const, mode })),
    ...(['failed', 'quiet', 'needs input', 'muted'] as const).map(status => ({ status, mode: 'drain_all' as const })),
  ].map(({ status, mode }) => [`${status} (${mode})`, status, mode] as const))(
    'collects an admitted Follow report and releases a %s helper at the correct boundary', async (_label, status, mode) => {
    const f = await journey();
    try {
      const now = BigInt(Date.now());
      const another = await f.createSession(f.m1);
      const authentication = createPresentUserSessionAccessAuthentication();
      for (const helper of [f.s1, another]) {
        await db.session.update({ where: { id: helper.id }, data: { originKind: 'session', originSessionId: f.s2.id } });
        expect(await setSessionManager({ accountId: f.account.id, sessionId: helper.id, managerSessionId: f.s2.id,
          expectedManagerSessionId: null, authentication })).toMatchObject({ ok: true });
      }
      const manager = await db.sessionFollowEdge.findUniqueOrThrow({ where: { managerSourceSessionId: f.s1.id } });
      await db.session.update({ where: { id: another.id }, data: { active: true, latestTurnId: 'ongoing-turn',
        latestTurnStatus: 'in_progress', runtimeActivityState: 'active', runtimeActivityActiveCount: 1,
        runtimeActivityObservedAt: now, runtimeActivityRevision: 1n } });
      const sourceTurn = { id: 'terminal-turn', status: status === 'failed' ? 'failed' : 'completed' } as const;
      await db.sessionTurn.create({ data: { sessionId: f.s1.id, turnId: sourceTurn.id, status: sourceTurn.status,
        startedAt: now, updatedAt: now, terminalAt: now,
        transcriptAnchorsJson: JSON.stringify({ userMessageSeqs: [1], startUserMessageSeq: 1, endSeqInclusive: 1 }) } });
      await db.session.update({ where: { id: f.s1.id }, data: { seq: 2, latestTurnId: sourceTurn.id,
        latestTurnStatus: sourceTurn.status, latestTurnStatusObservedAt: now,
        runtimeActivityState: 'idle', runtimeActivityActiveCount: 0, runtimeActivityObservedAt: now,
        runtimeActivityRevision: 1n } });
      await db.sessionMessage.create({ data: { sessionId: f.s1.id, localId: 'helper-start', seq: 1, messageRole: 'user',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Start working' } } },
        acceptedTurnId: sourceTurn.id, acceptedTurnKind: 'newTurn', turnStartWitnessId: sourceTurn.id,
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: f.account.id, sessionRelationship: 'owner' } } });
      const reportLocalId = 'progress-report';
      await db.sessionMessage.create({ data: { sessionId: f.s1.id, localId: reportLocalId, seq: 2, messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Progress' } } } } });
      const host = buildTrustedHostSessionInputAdmissionV1('agent');
      const token = await auth.createToken(f.account.id, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
      const sendFollow = async (followDeliveryV1: ReturnType<typeof SessionFollowInputV1Schema.parse>) => {
        const localId = deriveSessionFollowInputLocalIdV1({ destinationSessionId: f.s2.id, original: followDeliveryV1.original });
        const admitted = await f.app.inject({ method: 'POST', url: `/v2/sessions/${f.s2.id}/pending`,
          headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' },
          payload: { localId, targetMachineId: f.m2.id,
            followDeliveryV1, followRelations: [{ relation: 'manager', attachedAt: manager.attachedAt.getTime() }],
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Helper noticed' },
              meta: withSessionInputRequestV1({ [SESSION_MESSAGE_PROVENANCE_META_KEY]: host.provenance },
                { ...host.request, followDeliveryV1 }) } } } });
        expect(admitted.statusCode, admitted.body).toBe(200);
        const stored = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.s2.id, localId } } });
        expect(stored.inputAdmissionReceipt).toMatchObject({ followDeliveryV1 });
        return { localId, createdAt: stored.createdAt };
      };
      const receiver = await registerCollectionPublisher(f);
      const opener = await f.enqueueCollectionHttpInput(null, 'Working before a helper writes');
      expect(await receiver.claimThroughSocket(readyForPending)).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: opener },
      });
      const openedTurnId = await acceptTogetherOpening(receiver, opener);
      const report = await sendFollow(SessionFollowInputV1Schema.parse({ v: 1,
        delivery: status === 'muted' ? 'next_turn' : 'wake',
        original: { sourceSessionId: f.s1.id, sourceMessage: { localId: reportLocalId, seq: 2 } }, event: { kind: 'update_posted' } }));
      if (status === 'completed') {
        const activeReceiver = await connectActivePendingReceiver(f, receiver, mode, openedTurnId);
        try {
          expect(await activeReceiver.claim(opener, new AbortController().signal)).toMatchObject({
            ok: true, didMaterialize: false, deferredReason: 'waiting_for_foreground_turn',
          });
        } finally { await activeReceiver.close(); }
      } else {
        expect(await receiver.claimThroughSocket({ ...readyForPending, foregroundState: 'active_steerable',
          togetherWithLocalId: opener })).toMatchObject({
          ok: true, didMaterialize: false, deferredReason: 'waiting_for_foreground_turn',
        });
      }
      const claimOptions = { ...receiver, collectAfterMinutes: 2, deliveryState: 'provider',
        deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' } as const;
      if (status === 'muted') {
        expect((await f.pending(f.s2.id)).find(row => row.localId === report.localId)).toMatchObject({ ...report, status: "queued", deliveryState: null });
        return;
      }
      const waiting = { ok: true, didMaterialize: false, deferredReason: 'collecting_session_messages',
        collectUntilMs: report.createdAt.getTime() + 120_000 };
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject(waiting);

      let following;
      if (status === 'quiet') {
        const quietLocalId = 'helper-quiet';
        const body = { type: 'helper-quiet-v1', summary: 'Helper is quiet', quietV1: { elapsedMs: 300_000 } } as const;
        await db.sessionMessage.create({ data: { sessionId: f.s1.id, localId: quietLocalId, seq: 3,
          messageRole: resolveAcpSessionMessageRole(body),
          content: { t: 'plain', v: buildAcpAgentMessageEnvelope({ provider: 'happier', body }) } } });
        await db.session.update({ where: { id: f.s1.id }, data: { seq: 3 } });
        following = { original: { sourceSessionId: f.s1.id, sourceMessage: { localId: quietLocalId, seq: 3 } },
          event: { kind: 'helper_quiet' } };
      } else if (status === 'needs input') {
        const request = { requestId: 'question', createdAt: Number(now),
          currentHandler: { kind: 'session', sessionId: f.s2.id } };
        await db.session.update({ where: { id: f.s1.id }, data: { agentStateVersion: 1,
          pendingUserActionRequestCount: 1, agentState: JSON.stringify({ requests: { question: { createdAt: request.createdAt } } }) } });
        following = { original: { sourceSessionId: f.s1.id, sourceRequests: { agentStateVersion: 1, requests: [request] } },
          requestEvents: [{ requestId: request.requestId, event: { kind: 'needs_you', type: 'decision', handling: 'manager' } }] };
      } else {
        following = { original: { sourceSessionId: f.s1.id, sourceTurn },
          event: { kind: status === 'completed' ? 'finished' : 'failed_or_stopped' } };
      }
      const terminal = await sendFollow(SessionFollowInputV1Schema.parse({ v: 1, delivery: 'wake', ...following }));
      if (status === 'completed') {
        expect(await materializeNextPendingMessage(claimOptions)).toMatchObject(waiting);
        await db.session.update({ where: { id: another.id }, data: { latestTurnStatus: 'completed',
          runtimeActivityState: 'idle', runtimeActivityActiveCount: 0, runtimeActivityRevision: 2n } });
      }
      expect(await materializeNextPendingMessage(claimOptions)).toMatchObject({
        ok: true, didMaterialize: true, collectionSuccessorLocalId: terminal.localId, message: { localId: report.localId },
      });
      const claimedTerminal = await materializeNextPendingMessage({ ...claimOptions, collectAfterMinutes: 0,
        retainedContext: { localIds: [report.localId], collectedSessionMessageLocalIds: [report.localId],
          collectionExpectedLocalId: terminal.localId } });
      expect(claimedTerminal).toMatchObject({ ok: true, didMaterialize: true, message: { localId: terminal.localId } });
      expect(claimedTerminal).not.toHaveProperty('collectionSuccessorLocalId');
    } finally {
      await f.close();
    }
  });

  it('claims a marked original immediately when collection is Off', async () => {
    const f = await journey();
    try {
      expect(await f.call('session.message.send', { sessionId: f.s2.id, message: 'Ordinary peer report' })).toMatchObject({
        ok: true, result: { status: 'accepted' },
      });
      const [first] = await f.pending(f.s2.id);
      const receiver = await registerCollectionPublisher(f);
      expect(await materializeNextPendingMessage({ ...receiver, collectAfterMinutes: null,
        deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' })).toMatchObject({
        ok: true, didMaterialize: true, message: { localId: first?.localId },
      });
    } finally {
      await f.close();
    }
  });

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

        const now = BigInt(Date.now());
        await db.sessionTurn.create({ data: { sessionId: f.s1.id, turnId: 'turn-1', status: 'in_progress',
          startedAt: now, updatedAt: now } });
        const later = await f.call('session.message.send', { ...ask('return'), localId: 'ask-for-later' });
        expect(later, diagnostics(later)).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'ask-for-later' } });
        const returned = await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: {
          sessionId: f.foreign.id, localId: 'ask-for-later',
        } } });
        expect(returned.replyProgress).toMatchObject({ mode: 'return', disposition: 'return_pending',
          sourceSession: { sourceSessionId: f.s1.id, sourceTurnId: 'turn-1' }, outcome: { kind: 'answer' } });
        expect(JSON.stringify(returned.content)).not.toContain(f.s1.id);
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
