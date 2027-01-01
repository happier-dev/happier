import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Mock } from 'vitest';

import { deriveBoxPublicKeyFromSeed, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionMachineBootstrapV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { installationKeyPairFixture, installationRecipientAnswerFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { reloadConfiguration } from '@/configuration';
import { bindApiSessionSocketMock, createSealedRpcSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';

export type SessionRpcCall = Readonly<{ method: string; params: unknown }>;

const ACCOUNT_ID = 'account-integration-1';
export const SESSION_MACHINE_ID = 'machine-integration-1';
const HOME_ID = 'srv_command_home';
const MACHINE_INSTALLATION_ID = 'installation-integration-1';
const READ_AGENTS = `${SESSION_MACHINE_ID}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`;
const agent = (id: string, title: string) => ({ [`happier.agent.${id}/${id}`]: { id, title,
  capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } });

/**
 * One Account's Home for `happier session …` integration tests: what a sign-in, the settings writer, a Machine and a
 * Session really leave there. Only HTTP and Socket.IO are substituted; `answer` stands for the Session or its Machine.
 */
export async function startSessionCommandHome(mockIo: Mock, options: Readonly<{
  sessionId: string;
  mode?: 'e2ee' | 'plain';
  active?: boolean;
  archived?: boolean;
  recipientAccess?: 'edit' | 'view';
  wakeFromPending?: 'starts' | 'held_by_person';
  /** Another person's Account that owns the Session's Machine; the signed-in person is its guest. */
  machineOwner?: string;
  actions?: Readonly<Record<string, unknown>>;
  /** Private facts of the stored Session beside its folder, Agent and Machine. */
  metadata?: Readonly<Record<string, unknown>>;
  /** What the Session's own Machine calls itself. */
  machineName?: string;
  /** The Home issues an installation-bound authorization before dispatching the Action. */
  admitPlainMachineAction?: boolean;
  /** The installed Machine's Action response, received through the plain Home transport. */
  answerPlainMachineAction?: (action: Readonly<{ actionId: string; input: unknown; token: string }>) =>
    Promise<ActionExecuteResult>;
  answer: (call: SessionRpcCall) => unknown;
}>) {
  const mode = options.mode ?? (options.answerPlainMachineAction ? 'plain' : 'e2ee');
  const accountClaims = { sub: ACCOUNT_ID, ...(options.answerPlainMachineAction
    ? { tokenEpoch: 1, provenance: { v: 1, kind: 'account', authority: 'present_user' } } : {}) };
  const token = `e30.${Buffer.from(JSON.stringify(accountClaims)).toString('base64url')}.sig`;
  const encrypted = mode === 'e2ee';
  const contentKey = new Uint8Array(32).fill(3);
  const machineKey = new Uint8Array(32).fill(8);
  const settings = { schemaVersion: 2, actionsSettingsV1: { v: 1, actions: options.actions ?? {} } };
  const ownerMetadata = { path: '/tmp', flavor: 'claude', machineId: SESSION_MACHINE_ID, ...options.metadata };
  const metadata = options.recipientAccess ? projectSessionSharedMetadataV1({ metadata: ownerMetadata }) : ownerMetadata;
  const dataEncryptionKey = encrypted ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
    purpose: 'session', suite: 'legacy', dataKey: contentKey, recipientPublicKey: deriveBoxPublicKeyFromSeed(machineKey),
    randomBytes: (length) => new Uint8Array(length).fill(5),
  }), 'base64') : null;
  const home = {
    token,
    /** What the Session or its Machine was asked to do, without the Machine's Agents read. */
    calls: [] as SessionRpcCall[],
    answer: options.answer,
    /** Actions this Home was asked to admit or authorize. It refuses each, as for a share that has ended. */
    actionRequests: [] as Readonly<{ path: string; request: unknown }>[],
    credentialReads: 0,
    wakeObservations: [] as string[],
    pendingRequests: [] as Readonly<{ localId: string; resumeWhenAvailable: boolean }>[],
    active: options.active ?? false,
    archived: options.archived ?? false,
    settings: (encrypted ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings', material: { type: 'dataKey', machineKey },
      payload: settings, randomBytes: (length) => new Uint8Array(length).fill(7),
    }) } : { t: 'plain', v: settings }) as Readonly<{ t: 'encrypted'; c: string }> | Readonly<{ t: 'plain'; v: typeof settings }>,
    /** Runs the command as the signed-in person and returns its JSON envelope. */
    run: async (argv: string[]) => {
      const { handleSessionCommand } = await import('../handleSessionCommand');
      const output = captureConsoleJsonOutput();
      try {
        await handleSessionCommand([...argv, '--json'], { readCredentialsFn: async () => (home.credentialReads += 1, {
          token,
          encryption: encrypted
            ? { type: 'dataKey', publicKey: deriveBoxPublicKeyFromSeed(machineKey), machineKey } : null,
        }) });
        return output.json();
      } finally {
        output.restore();
      }
    },
    stop: async () => {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await removeTempDir(homeDir);
      envScope.restore();
      reloadConfiguration();
    },
  };

  let wakeWaiting = false;
  const session = () => ({
    ...(wakeWaiting && home.pendingRequests[0] ? {
      pendingActivationAuthorization: { requestId: home.pendingRequests[0].localId, requestedAt: 1, status: 'waiting' },
    } : {}),
    id: options.sessionId, seq: 1, createdAt: 1, updatedAt: 2, active: home.active, activeAt: 0,
    ...(home.archived ? { archivedAt: 3 } : {}),
    metadataVersion: 0, agentStateVersion: 0, pendingCount: 0, pendingVersion: 0,
    ...(encrypted ? {} : { encryptionMode: 'plain' }), dataEncryptionKey,
    ...(options.recipientAccess
      ? { share: { accessLevel: options.recipientAccess, canApprovePermissions: false }, metadataLayoutVersion: 1 }
      : { machineId: SESSION_MACHINE_ID, share: null }),
  });
  const installation = options.admitPlainMachineAction
    ? installationRecipientAnswerFixture(installationKeyPairFixture(), MACHINE_INSTALLATION_ID)
    : undefined;
  const machine = ExternalActionMachineBootstrapV1Schema.parse({
    id: SESSION_MACHINE_ID, kind: 'persistent',
    ...(options.machineOwner || installation ? { installationId: MACHINE_INSTALLATION_ID } : {}),
    active: true, revokedAt: null, replacedByMachineId: null,
    dataEncryptionKey: dataEncryptionKey ?? MACHINE_PLAIN_DATA_KEY_MARKER,
    access: { custodian: { accountId: options.machineOwner ?? ACCOUNT_ID, displayName: 'Owner' }, role: options.machineOwner ? 'use' : 'manage', resourceMode: mode, accessState: 'ready' },
  });
  const machineName = options.machineName ? { metadata: createMachineContentCodec({ encryptionMode: 'plain' }).encodeStored({
    host: 'their-computer', displayName: options.machineName, platform: 'linux', happyCliVersion: 'test',
    homeDir: '/home/them', happyHomeDir: '/home/them/.happier' }), metadataVersion: 1 } : {};
  const read = (route: string): unknown => {
    switch (route) {
      case 'GET /v1/features': case 'GET /v1/features/authenticated': return options.machineOwner || options.answerPlainMachineAction
        ? { features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: HOME_ID } } } : undefined;
      case 'GET /v2/account/settings': return { version: 1, content: home.settings };
      case 'GET /v1/account/encryption': return { mode, updatedAt: 1 };
      case 'GET /v1/account/encryption/currentness':
        return createAccountEncryptionCurrentnessFixture({ mode, version: 1, updatedAt: 1 });
      case 'GET /v1/machines': return options.recipientAccess ? [] : [machine];
      case `GET /v1/machines/${SESSION_MACHINE_ID}`: return options.recipientAccess ? undefined : { machine: { ...machine, ...machineName,
        // A request to someone else's Machine is sealed for its installation.
        ...(installation ?? (options.machineOwner
          ? { installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url') } : {})) } };
      case `POST /v2/sessions/${options.sessionId}/unarchive`:
        home.archived = false;
        return { success: true, archivedAt: null };
      case 'POST /v2/sessions/lookup-by-tags': return { sessions: [] };
      // List rows leave the documents out; only the Session's own read carries them.
      case `GET /v2/sessions/${options.sessionId}/pending`:
        return options.wakeFromPending ? { pending: home.active ? [] : home.pendingRequests.map(({ localId }) => ({
          localId, status: 'queued', deliveryStatus: { status: 'queued' },
        })) } : undefined;
      case 'GET /v2/sessions': return { sessions: [{ ...session(), documents: 'omitted', metadataAudience: 'owner',
        agentStateDocument: 'omitted', metadataLayoutVersion: 0 }], nextCursor: null, hasNext: false };
      case 'GET /v2/sessions/archived': return { sessions: [], nextCursor: null, hasNext: false };
      case `GET /v2/sessions/${options.sessionId}`: return { session: { ...session(), agentState: null,
        metadata: encrypted ? encodeBase64(encryptWithDataKey(metadata, contentKey), 'base64') : JSON.stringify(metadata) } };
      default: return undefined;
    }
  };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://home.test').pathname;
    if (request.method === 'POST' && path.startsWith('/v1/actions/')) {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const asked = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      home.actionRequests.push({ path, request: asked });
      const authorizationRoute = path.endsWith('/execution-authorization');
      const actionId = ActionIdSchema.safeParse(path.split('/')[3]);
      const admitted = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(asked);
      if (options.answerPlainMachineAction && installation && actionId.success && admitted.success
        && request.headers.authorization === `Bearer ${token}`) {
        const { envelope, machineId, executionAuthorization } = admitted.data;
        if (envelope.v === 1 && envelope.target?.kind === 'machine'
          && machineId === SESSION_MACHINE_ID && envelope.target.machineId === machineId) {
          const binding = {
            accountId: ACCOUNT_ID, custodianAccountId: ACCOUNT_ID, authentication: { kind: 'account', tokenEpoch: 1 },
            serverIdentityId: HOME_ID, machineId, installationId: MACHINE_INSTALLATION_ID, accountEncryptionMode: 'plain',
            actionId: actionId.data, requestId: envelope.requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target: envelope.target,
          };
          const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'session-command-admission', installationRecipient: installation, binding,
          });
          if (authorizationRoute) {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify(authorization));
            return;
          }
          if (executionAuthorization?.token === authorization.token
            && executionAuthorization.binding.requestEnvelopeDigest === binding.requestEnvelopeDigest) {
            const execution = await options.answerPlainMachineAction({ actionId: actionId.data, input: envelope.input, token });
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ v: 1, actionId: actionId.data, requestId: envelope.requestId, execution }));
            return;
          }
        }
      }
      const envelope = ExternalActionRequestEnvelopeV1Schema.safeParse(asked);
      if (!installation && options.answerPlainMachineAction && envelope.success && request.headers.authorization === `Bearer ${token}`) {
        const actionId = path.slice('/v1/actions/'.length);
        const execution = await options.answerPlainMachineAction({ actionId, input: envelope.data.input, token });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ v: 1, actionId, requestId: envelope.data.requestId, execution }));
        return;
      }
      response.writeHead(403, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'credential_scope_denied' }));
      return;
    }
    if (options.wakeFromPending && request.method === 'POST' && path === `/v2/sessions/${options.sessionId}/pending`) {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      home.pendingRequests.push(payload);
      wakeWaiting = payload.resumeWhenAvailable === true;
      response.writeHead(200, { 'content-type': 'application/json' });
      // A recipient's enqueue response does not carry Home's activation receipt.
      response.end(JSON.stringify({ didWrite: true, pending: { localId: payload.localId }, requestedAction: { v: 1, kind: 'enqueue' }, pendingCount: 1, pendingVersion: 1 }));
      return;
    }
    const body = read(`${request.method} ${path}`);
    response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
    const readingWake = request.method === 'GET' && path === `/v2/sessions/${options.sessionId}` && home.pendingRequests.length > 0;
    if (readingWake) home.wakeObservations.push(wakeWaiting ? 'waiting' : 'cleared');
    const observedWaiting = readingWake && wakeWaiting;
    response.end(body === undefined ? undefined : JSON.stringify(body), () => {
      if (!observedWaiting || !wakeWaiting) return;
      wakeWaiting = false;
      home.active = options.wakeFromPending === 'starts';
      if (home.active) {
        socket.trigger('ephemeral', { type: 'activity', id: options.sessionId, active: true, activeAt: Date.now() });
      } else {
        socket.trigger('update', { id: 'wake-cleared', seq: 2, createdAt: Date.now(),
          body: { t: 'pending-changed', sid: options.sessionId, pendingCount: 1, pendingVersion: 2 } });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const homeDir = await createTempDir('happier-cli-session-command-');
  const envScope = createEnvKeyScope(['HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_DIR']);
  process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:3000';
  process.env.HAPPIER_HOME_DIR = homeDir;
  reloadConfiguration();

  // The Session and Machine envelopes above carry the same content key.
  const socket = createSealedRpcSocketStub(encrypted ? contentKey : null, (call) => {
    if (call.method === READ_AGENTS) return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {},
      agentsById: { ...agent('claude', 'Claude Code'), ...agent('codex', 'Codex') } } };
    home.calls.push(call);
    return home.answer(call);
  });
  bindApiSessionSocketMock(mockIo, socket);
  return home;
}
