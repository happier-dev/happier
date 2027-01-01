import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { Server } from 'socket.io';
import { io as connectSocket } from 'socket.io-client';
import { createRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { beforeEach, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import type { Fastify as AppFastify } from '../../../../server/sources/app/api/types';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '../../../../server/sources/testkit/rotatedAccount';
import { db } from '../../../../server/sources/storage/db';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '../../../../server/sources/app/api/routes/account/registerAccountProfileRoute';
import { registerAccountSettingsRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountSettingsRoutes';
import { registerAutomationActionIndexRoutes } from '../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { auth } from '../../../../server/sources/app/auth/auth';
import { enableAuthentication } from '../../../../server/sources/app/api/utils/enableAuthentication';
import { artifactsRoutes } from '../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { registerRemoteMcpRoutes } from '../../../../server/sources/app/api/routes/mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '../../../../server/sources/app/api/routes/mcp/remoteMcpTestWire';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { createExternalActionDaemonDispatcher, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import { buildRpcMethodRoom } from '../../../../server/sources/app/api/socket/rpc/rpcMethodRoom';
import { qualifyCurrentAccountStoredContentSocket } from '../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import * as installationIdentity from '@/daemon/identity/store';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDaemonApprovalExecutionAuthorizationPreparer } from './approvalExecutionAuthorization';
import { executeExternalAction } from './executeExternalAction';
import { projectInstalledAccountEncryption } from './installedAccountEncryption';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationIdentity, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const CANARY = 'canary-held-document-4d1b';

// Real OAuth, Home admission, Artifact storage, daemon hold and replay. Only the
// unrelated Account facts and the feature snapshot are substituted over HTTP.
it.each(['approved', 'consent withdrawn'] as const)('holds an assistant write as Account ciphertext until its person decides (%s)', async outcome => {
  const serverIdentityId = 'srv_mcp_hold';
  const sqlite = await createLightSqliteHarness({ tempDirPrefix: 'mcp-hold-', initAuth: true, initEncrypt: true,
    env: { HAPPIER_SERVER_IDENTITY_ID: serverIdentityId, HAPPIER_PUBLIC_SERVER_URL: 'https://home.happier.example',
      AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
  const app = fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
  enableAuthentication(typed);
  const io = new Server({ transports: ['websocket'] });
  io.attach(app.server);
  const daemonWork = new AbortController();
  let daemon: ReturnType<typeof connectSocket> | undefined;
  let restoreHttp: (() => void) | undefined;
  try {
    const account = await createRotatedE2eeAccount({ seed: 61 });
    const { accountId } = account;
    const machineId = randomUUID();
    const installationId = randomUUID();
    const installation = installationKeyPairFixture();
    await db.machine.create({ data: { id: machineId, accountId, installationId,
      installationPublicKey: Buffer.from(installation.ed25519PublicKey), installationMlDsa65PublicKey: Buffer.from(installation.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(Buffer.from(installation.publicKey)), metadata: 'opaque', active: true,
      operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
    vi.spyOn(installationIdentity, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, installationId,
      publicKey: encodeBase64(installation.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(installation.secretKey, 'base64url'), createdAt: 1 });
    const dispatch = createExternalActionDaemonDispatcher({ io });
    const clientId = 'https://claude.ai/oauth/mcp/client-metadata.json';
    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    const resource = 'https://home.happier.example/mcp';
    registerRemoteMcpRoutes(typed, { dispatch, oauth: { fetchClientMetadata: async () => ({
      client_id: clientId, client_name: 'Claude.ai', redirect_uris: [redirectUri],
      grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none',
    }) } });
    registerExternalActionRoutes(typed, { dispatch });
    artifactsRoutes(typed);
    const bearer = await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const installed = { token: bearer, encryption: { type: 'dataKey' as const, machineKey: account.retiredContent.secretKey,
      publicKey: account.retiredContent.publicKey, contentRoot: account.rotatedRoot } };
    // Home's own Account routes answer the encryption, seal recipient, profile and settings reads.
    for (const register of [registerAccountEncryptionRoutes, registerAccountProfileRoute, registerAccountSettingsRoutes,
      registerAutomationActionIndexRoutes]) register(typed);
    const features = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true } },
      capabilities: { serverIdentity: { serverIdentityId } } });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    restoreHttp = installAxiosFastifyAdapter({ app, origin: address });
    vi.stubGlobal('fetch', async () => Response.json(features));
    const resolveEncryption = async () => {
      const own = projectInstalledAccountEncryption(installed);
      return own && { ...own, serverIdentityId, resolveAuthenticatedOwnAccountId: async () => accountId };
    };
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'artifact.create': { approvalRequiredSurfaces: ['mcp'] } } });
    const executor = createCliActionExecutorFromCredentials({ credentials: installed, readCredentials: async () => installed,
      serverId: serverIdentityId, serverIdentityId, serverApiUrl: address, machineId,
      externalActionMachineRequestPrivateKey: installation.secretKey, externalActionMachineInstallationId: installationId,
      pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: { getActionsSettings: () => settings, getAccountSettings: () => null },
      prepareApprovalExecutionAuthorization: createDaemonApprovalExecutionAuthorizationPreparer({ receivingCustody: testAccountActionCustody, machineId,
        serverId: serverIdentityId, serverBaseUrl: address, daemonWorkSignal: daemonWork.signal, resolveEncryption,
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }) }) });
    const joined = new Promise<void>(resolve => io.once('connection', socket => {
      socket.data.clientType = 'machine-scoped'; socket.data.userId = accountId;
      socket.data.machineId = machineId; socket.data.verifiedMachineInstallationId = installationId;
      qualifyCurrentAccountStoredContentSocket(socket);
      void Promise.resolve(socket.join(buildRpcMethodRoom({ userId: accountId,
        method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` }))).then(resolve);
    }));
    daemon = connectSocket(address, { transports: ['websocket'], reconnection: false, autoConnect: false });
    daemon.on(SOCKET_RPC_EVENTS.REQUEST, async (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
      const request = ExternalActionDaemonDispatchRequestSchema.parse(packet.params);
      const result = await runWithServerHttpBaseUrl(address, () => executeExternalAction({
        receivingCustody: testAccountActionCustody,
        ...request, currentMachineId: machineId, currentAccountId: accountId, currentInstallationId: installationId,
        machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ actorAccountId: request.principal.accountId,
          custodianAccountId: accountId, machineId, installationId, role: 'manage', encryptionMode: 'e2ee' }),
        currentServerId: serverIdentityId, currentServerHttpBaseUrl: address, isInstallationCurrent: () => true,
        externalActionMachineRequestPrivateKey: installation.secretKey,
        verifyExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
          privateKey: installation.secretKey, installationId, serverHttpBaseUrl: address }),
        resolveEncryption, resolveTarget: async () => ({ kind: 'machine', machineId }),
        executor,
      }));
      acknowledge(result.kind === 'response' ? { kind: 'response', body: new TextEncoder().encode(result.prepared.body) } : result);
    });
    const connected = once(daemon, 'connect'); daemon.connect(); await Promise.all([connected, joined]);

    const verifier = 'mcp-hold-pkce-verifier-abcdefghijklmnopqrstuvwxyz-0123';
    const consentTokenId = randomUUID();
    const approved = await app.inject({ method: 'POST', url: '/oauth/mcp/authorize', headers: { authorization: `Bearer ${bearer}` },
      payload: { decision: 'approve', response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
        scope: 'mcp:tools', resource, grant: API_TOKEN_FULL_GRANT_V1, encrypted_content: 'via_home', token_id: consentTokenId,
        encrypted_content_proof: createRemoteAssistantConsentProofV2({ accountContentRoot: account.rotatedRoot,
          serverIdentityId, accountId, tokenId: consentTokenId,
          grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource, scope: 'mcp:tools', encryptedContent: 'via_home' } } }) } });
    expect(approved.statusCode, approved.body).toBe(200);
    const issued = await app.inject({ method: 'POST', url: '/oauth/mcp/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ grant_type: 'authorization_code', code: approved.json().code, redirect_uri: redirectUri,
        client_id: clientId, code_verifier: verifier, resource }).toString() });
    expect(issued.statusCode, issued.body).toBe(200);

    // The real Home routes may store their own Account artifacts first; only new rows belong to this write.
    const existing = (await db.artifact.findMany({ where: { accountId }, select: { id: true } })).map(row => row.id);
    const held = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
      headers: { authorization: `Bearer ${issued.json().access_token}` }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'action_execute', arguments: { actionId: 'artifact.create',
          input: { header: { title: CANARY }, body: CANARY } } } } }));
    expect(held.statusCode, held.body).toBe(200);
    const [hold, ...others] = await db.artifact.findMany({ where: { accountId, id: { notIn: existing } } });
    expect(others, held.body).toEqual([]);
    expect(hold, held.body).toBeDefined();
    expect(held.body).toContain(hold!.id);
    // The Home stored only ciphertext of the request, and nothing ran.
    const storedText = (row: object) => Object.values(row)
      .map(value => value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : JSON.stringify(value) ?? '').join('\n');
    expect(storedText(hold!)).not.toContain(CANARY);
    expect(Buffer.from(hold!.body).toString('base64')).not.toContain(Buffer.from(CANARY).toString('base64').slice(0, 24));

    if (outcome === 'consent withdrawn') {
      const oauthEncryptedContentProof = createRemoteAssistantConsentProofV2({ accountContentRoot: account.rotatedRoot,
        serverIdentityId, accountId, tokenId: consentTokenId,
        grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource, scope: 'mcp:tools' } } });
      await auth.updateApiToken({ accountId, tokenId: consentTokenId, oauthEncryptedContent: null, oauthEncryptedContentProof });
    }
    const decide = () => runWithServerHttpBaseUrl(address, () => executor.execute('approval.request.decide',
      { artifactId: hold!.id, decision: 'approve' }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: serverIdentityId, serverIdentityId, runtimeAccountId: accountId }));
    const decision = await decide();
    const created = await db.artifact.findMany({ where: { accountId, id: { notIn: [...existing, hold!.id] } } });
    if (outcome === 'consent withdrawn') {
      expect(JSON.stringify(decision)).not.toContain('"status":"executed"');
      expect(created, JSON.stringify(decision)).toEqual([]);
      return;
    }
    // The decision is recorded and nothing readable is written. Whether Home then admits the replayed
    // write is Home's signed-purpose rule for a token root, which this packet doesn't change.
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
    for (const row of created) expect(storedText(row)).not.toContain(CANARY);
    expect(JSON.stringify(decision)).not.toContain(CANARY);
  } finally {
    daemonWork.abort();
    daemon?.disconnect(); await io.close(); await app.close();
    restoreHttp?.(); vi.unstubAllGlobals(); vi.restoreAllMocks(); await sqlite.close();
  }
});
