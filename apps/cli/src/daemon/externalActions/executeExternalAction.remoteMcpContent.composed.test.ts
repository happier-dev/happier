import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { Server } from 'socket.io';
import { io as connectSocket } from 'socket.io-client';
import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { ArtifactBodyEnvelopeV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { LOCAL_HISTORY_ACTION } from '@happier-dev/protocol/actions/specs/localHistoryActionIdsV1';
import { LocalHistoryStatusResultV1Schema } from '@happier-dev/protocol/storage/localHistoryV1';
import { createRemoteAssistantConsentProofV1 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import type { Fastify as AppFastify } from '../../../../server/sources/app/api/types';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '../../../../server/sources/testkit/rotatedAccount';
import { db } from '../../../../server/sources/storage/db';
import { auth } from '../../../../server/sources/app/auth/auth';
import { enableAuthentication } from '../../../../server/sources/app/api/utils/enableAuthentication';
import { registerRemoteMcpRoutes } from '../../../../server/sources/app/api/routes/mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '../../../../server/sources/app/api/routes/mcp/remoteMcpTestWire';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { createExternalActionDaemonDispatcher, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import { buildRpcMethodRoom } from '../../../../server/sources/app/api/socket/rpc/rpcMethodRoom';
import { qualifyCurrentAccountStoredContentSocket } from '../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { encryptWithDataKey } from '@/api/encryption';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountHomeHttp, registerAccountArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';
import { createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { executeExternalAction } from './executeExternalAction';
import { projectInstalledAccountEncryption } from './installedAccountEncryption';

// Captured PARITY-DESIGN shape: action.invoke -> work/read({artifactId}) -> artifact.get.
// Only the installed plugin and Artifact HTTP transport are fixtures. OAuth,
// Home admission, socket dispatch, daemon execution, services and crypto stay real.
it.each(['plain', 'dataKey', 'contentRoot'] as const)('keeps remote MCP content private with $0 Account custody', async custody => {
  const mode = custody === 'plain' ? 'plain' : 'e2ee';
  const serverIdentityId = 'srv_mcp_content';
  const sqlite = await createLightSqliteHarness({ tempDirPrefix: 'mcp-content-', initAuth: true, initEncrypt: true,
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
  let daemon: ReturnType<typeof connectSocket> | undefined;
  let restoreHttp: (() => void) | undefined;
  try {
    const account = await createRotatedE2eeAccount({ seed: 53 });
    const accountId = mode === 'plain' ? (await db.account.create({ data: { encryptionMode: 'plain' } })).id : account.accountId;
    const machineId = randomUUID();
    const installationId = randomUUID();
    const installation = tweetnacl.sign.keyPair();
    await db.machine.create({ data: { id: machineId, accountId, installationId,
      installationPublicKey: Buffer.from(installation.publicKey),
      metadata: mode === 'plain' ? encodePlainMachineStoredContent({ host: 'mcp-fixture', platform: 'linux', happyCliVersion: 'test' }) : 'opaque',
      ...(mode === 'plain' ? { dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } : {}), active: true,
      operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
    const dispatch = createExternalActionDaemonDispatcher({ io });
    const clientId = 'https://claude.ai/oauth/mcp/client-metadata.json';
    const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
    registerRemoteMcpRoutes(typed, { dispatch, oauth: { fetchClientMetadata: async () => ({
      client_id: clientId, client_name: 'Claude.ai', redirect_uris: [redirectUri],
      grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none',
    }) } });
    registerExternalActionRoutes(typed, { dispatch });
    const bearer = await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const encryption = custody === 'plain' ? null : custody === 'dataKey'
      ? { type: 'dataKey' as const, machineKey: account.retiredContent.secretKey,
          publicKey: account.retiredContent.publicKey, contentRoot: account.rotatedRoot }
      : { type: 'rotatedContent' as const, contentRoot: account.rotatedRoot, recoveryLocator: new Uint8Array(32).fill(54) };
    const installed = { token: bearer, encryption };
    const retainedRoot = account.rotatedRoot.slice();
    const key = await createResourceDataKey({ credentials: installed, mode, suite: 'self', purpose: 'artifact' });
    const artifactId = randomUUID();
    const header = { kind: 'design_work.v1', title: 'PARITY-DESIGN fixture' };
    const work = { v: 1, kind: 'design_work.v1', roots: ['page'], nodes: {
      page: { kind: 'screen', title: 'Social kit', children: [] } }, frames: {}, breakpoints: [] };
    // Artifact HTTP is a transport boundary; seed genuine owner-encrypted bytes.
    const features = registerAccountHomeHttp(app, { accountId, serverId: serverIdentityId, encryptionMode: mode,
      actionHttpBodyAlreadyEnabled: true });
    const artifacts = registerAccountArtifactRoutes(app, accountId, { encryptionMode: mode });
    const body = ArtifactBodyEnvelopeV1Schema.parse({ body: JSON.stringify(work) });
    artifacts.seed(artifactId,
      key.mode === 'plain' ? encodePlainArtifactStoredContent(header) : Buffer.from(encryptWithDataKey(header, key.dataKey)).toString('base64'),
      key.mode === 'plain' ? encodePlainArtifactStoredContent(body) : Buffer.from(encryptWithDataKey(body, key.dataKey)).toString('base64'),
      key.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : key.dataEncryptionKey);
    const artifactRequests: Array<{ path: string; hasBearer: boolean; hasInstalledBearer: boolean; hasExecutionProof: boolean }> = [];
    // Observe after the real HTTP frame decoder restores the signed headers.
    app.addHook('preValidation', async request => {
      if (request.url.startsWith('/v1/artifacts/')) artifactRequests.push({ path: request.url,
        hasBearer: request.headers.authorization !== undefined,
        hasInstalledBearer: request.headers.authorization === `Bearer ${bearer}`,
        hasExecutionProof: typeof request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'string' });
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    restoreHttp = installAxiosFastifyAdapter({ app, origin: address });
    vi.stubGlobal('fetch', async () => Response.json(features));
    const ownStore = createAccountArtifactStore({ credentials: installed, serverIdentityId,
      getAccountEncryptionMode: async () => mode });
    const control = await runWithServerHttpBaseUrl(address, () => ownStore.read(artifactId, {
      includeSharedAudience: false, prepareRecipients: false,
    }));
    expect(control).toMatchObject({ header, body: JSON.stringify(work) });
    artifactRequests.length = 0;
    let selectedArtifactId = artifactId;
    let metadataOnly = false;
    let pluginRuns = 0;
    let openedArtifact: unknown;
    const executor = createCliActionExecutorFromCredentials({ credentials: installed, readCredentials: async () => installed,
      serverId: serverIdentityId, serverIdentityId, serverApiUrl: address, machineId,
      externalActionMachineRequestPrivateKey: installation.secretKey, externalActionMachineInstallationId: installationId,
      pluginActionExecutionOwner: 'current_process' });
    const services = createProductionPluginInvocationServiceOwners({ actionExecutor: executor,
      invokeContributedAction: request => invoke(request) });
    const runtime = createExternalActionRuntime('global', 'happier.design', async context => {
      pluginRuns += 1;
      // The installed plugin's metadata branch requires no encrypted content.
      openedArtifact = metadataOnly ? { items: [{ artifactId }] }
        : await context.services.actions.execute('artifact.get', { artifactId: selectedArtifactId });
    }, () => ({ serverIdentityId, materializationRef: { pluginId: 'happier.design', machineId,
      materializationId: 'mcp-design-fixture' } }), () => ({ serverId: serverIdentityId, machineId }),
    undefined, services, 'safe', undefined,
    { localId: 'work/read', surfaces: ['mcp'], onInput: input => {
      if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.artifactId !== 'string') {
        throw new Error('Expected captured Work read input');
      }
      selectedArtifactId = input.artifactId;
      metadataOnly = input.metadataOnly === true;
    } });
    const lease: PluginRuntimeRegistryLease = { registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {} };
    const invoke: ReturnType<typeof createDaemonExternalActionContributedInvoker> =
      createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => lease });
    const historyStatus = LocalHistoryStatusResultV1Schema.parse({ sources: [], keptDueAtMs: null });
    let historyReads = 0;
    const patExecutor = createCliActionExecutorFromCredentials({ credentials: installed, readCredentials: async () => installed,
      serverId: serverIdentityId, serverIdentityId, serverApiUrl: address, machineId,
      externalActionMachineRequestPrivateKey: installation.secretKey, externalActionMachineInstallationId: installationId,
      pluginActionExecutionOwner: 'current_process', invokeContributedAction: invoke,
      machineActionDirectTargetTransport: { machineId, invoke: async (method, request) => {
        expect(method).toBe(LOCAL_HISTORY_ACTION.status);
        expect(request).toMatchObject({ machineId, includeTotals: false });
        historyReads += 1;
        return historyStatus;
      } } });
    const joined = new Promise<void>(resolve => io.once('connection', socket => {
      socket.data.clientType = 'machine-scoped'; socket.data.userId = accountId;
      socket.data.machineId = machineId; socket.data.verifiedMachineInstallationId = installationId;
      qualifyCurrentAccountStoredContentSocket(socket);
      void Promise.resolve(socket.join(buildRpcMethodRoom({ userId: accountId,
        method: `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` }))).then(resolve);
    }));
    daemon = connectSocket(address, { transports: ['websocket'], reconnection: false, autoConnect: false });
    let authenticatedOwnAccountId = accountId;
    let daemonResult: unknown;
    let dispatchCount = 0;
    daemon.on(SOCKET_RPC_EVENTS.REQUEST, async (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
      dispatchCount += 1;
      const request = ExternalActionDaemonDispatchRequestSchema.parse(packet.params);
      const result = await runWithServerHttpBaseUrl(address, () => executeExternalAction({
        ...request, currentMachineId: machineId, currentAccountId: accountId, currentInstallationId: installationId,
        machineAdmission: SocketRpcMachineAdmissionContextV1Schema.parse({ actorAccountId: request.principal.accountId,
          custodianAccountId: accountId, machineId, installationId, role: 'manage', encryptionMode: mode }),
        currentServerId: serverIdentityId, currentServerHttpBaseUrl: address,
        isInstallationCurrent: () => true,
        externalActionMachineRequestPrivateKey: installation.secretKey,
        verifyExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({ ...args,
          privateKey: installation.secretKey, installationId, serverHttpBaseUrl: address }),
        // The daemon's own producer; a plain Account has no keys to project.
        resolveEncryption: async () => {
          const own = projectInstalledAccountEncryption(installed);
          return own && { ...own, serverIdentityId, resolveAuthenticatedOwnAccountId: async () => authenticatedOwnAccountId };
        },
        resolveTarget: async () => ({ kind: 'machine', machineId }),
        executor: patExecutor, resolvePatExecutor: () => patExecutor,
      }));
      daemonResult = result;
      acknowledge(result.kind === 'response' ? { kind: 'response', body: new TextEncoder().encode(result.prepared.body) } : result);
    });
    const connected = once(daemon, 'connect'); daemon.connect(); await Promise.all([connected, joined]);
    let connectedTokenId = '';
    // The person's app writes the consent proof with its Account content root, for the token id it chose.
    type Consent = Readonly<{ accountContentRoot: Uint8Array; proofTokenId?: string }>;
    const ownConsent = (): Consent | undefined => {
      const accountContentRoot = resolveCliAccountScopedCryptoMaterial(installed)?.contentRoot;
      return accountContentRoot && { accountContentRoot };
    };
    const oauthToken = async (personId: string, consent?: Consent) => {
      const tokenId = randomUUID();
      const person = await auth.createToken(personId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
      const verifier = 'mcp-content-pkce-verifier-abcdefghijklmnopqrstuvwxyz';
      const authorization = await app.inject({ method: 'POST', url: '/oauth/mcp/authorize', headers: { authorization: `Bearer ${person}` },
        payload: { decision: 'approve', response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
          scope: 'mcp:tools', resource: 'https://home.happier.example/mcp', grant: API_TOKEN_FULL_GRANT_V1,
          ...(consent ? { encrypted_content: 'via_home', token_id: tokenId,
            encrypted_content_proof: createRemoteAssistantConsentProofV1({ accountContentRoot: consent.accountContentRoot,
              serverIdentityId, accountId: personId, tokenId: consent.proofTokenId ?? tokenId }) } : {}) } });
      expect(authorization.statusCode, authorization.body).toBe(200);
      const token = await app.inject({ method: 'POST', url: '/oauth/mcp/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ grant_type: 'authorization_code', code: authorization.json().code, redirect_uri: redirectUri,
          client_id: clientId, code_verifier: verifier, resource: 'https://home.happier.example/mcp' }).toString() });
      expect(token.statusCode, token.body).toBe(200);
      connectedTokenId = token.json().token_id;
      if (consent) expect(connectedTokenId).toBe(tokenId);
      return token.json().access_token as string;
    };
    const token = await oauthToken(accountId);
    const call = async (accessToken: string, id = artifactId, metadataOnly = false) => {
      openedArtifact = undefined;
      const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
        headers: { authorization: `Bearer ${accessToken}` }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'action_execute', arguments: { actionId: 'action.invoke', machineId,
            input: { action: { pluginId: 'happier.design', localId: 'work/read' }, input: { artifactId: id, metadataOnly } } },
        } } }));
      expect(response.statusCode).toBe(200);
      const result = response.json().result;
      return { isError: result.isError === true, value: JSON.parse(result.content[0].text) };
    };
    const metadataResult = await call(token, artifactId, true);
    const metadataOpened = openedArtifact;
    const missingArtifact = { result: await call(token, randomUUID()), opened: openedArtifact };
    const result = await call(token);
    if (mode === 'plain') {
      expect(metadataResult, JSON.stringify(metadataResult)).toMatchObject({ isError: false });
      expect(metadataOpened).toEqual({ items: [{ artifactId }] });
      expect(missingArtifact).toMatchObject({ result: { isError: false }, opened: { artifact: null } });
      expect(result).toMatchObject({ isError: false });
      expect(openedArtifact).toMatchObject({ artifact: { header, body: JSON.stringify(work), revision: { headerVersion: 1, bodyVersion: 1 } } });
    } else {
      // A plugin reads for itself, so none starts here, not even one that would open nothing.
      for (const refused of [metadataResult, missingArtifact.result, result]) {
        expect(refused).toMatchObject({ isError: true, value: { errorCode: 'e2ee_machine_required', error: 'e2ee_machine_required' } });
      }
      expect(pluginRuns).toBe(0);
      expect(daemonResult).toMatchObject({ kind: 'response', response: {
        execution: { ok: false, errorCode: 'e2ee_machine_required', error: 'e2ee_machine_required' },
      } });
      expect(JSON.stringify(result)).not.toContain('Social kit');
    }
    if (mode === 'e2ee') {
      // The person allowed this connection to relay encrypted content; their own Machine opens it.
      const consent = ownConsent();
      expect(consent).toBeDefined();
      const consented = await oauthToken(accountId, consent);
      const consentedTokenId = connectedTokenId;
      const before = dispatchCount;
      const beforePluginReads = artifactRequests.length;
      expect(await call(consented)).toMatchObject({ isError: false });
      expect(openedArtifact).toMatchObject({ artifact: { header, body: JSON.stringify(work) } });
      // The plugin's own reader opened it with the call's copy of the keys, never the daemon's sign-in.
      const pluginReads = artifactRequests.slice(beforePluginReads);
      expect(pluginReads.length).toBeGreaterThan(0);
      expect(pluginReads.filter(request => request.hasBearer || request.hasInstalledBearer || !request.hasExecutionProof)).toEqual([]);
      const getOwn = async (bearerToken: string) => {
        const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
          headers: { authorization: `Bearer ${bearerToken}` }, payload: { jsonrpc: '2.0', id: 3, method: 'tools/call',
            params: { name: 'action_execute', arguments: { actionId: 'artifact.get', input: { artifactId } } } } }));
        expect(response.statusCode, response.body).toBe(200);
        const answer = response.json().result;
        return { isError: answer.isError === true, value: JSON.parse(answer.content[0].text) };
      };
      // No Machine named: Home picks this one and relays what it opened.
      expect(await getOwn(consented)).toMatchObject({ isError: false, value: { artifact: { header, body: JSON.stringify(work) } } });
      expect(dispatchCount).toBe(before + 2);
      // A daemon that can't prove the person is its own Account opens nothing and starts no plugin.
      authenticatedOwnAccountId = 'another-person';
      expect(await getOwn(consented)).toMatchObject({ isError: true, value: { errorCode: 'e2ee_machine_required' } });
      expect(await call(consented, artifactId, true)).toMatchObject({ isError: true, value: { errorCode: 'e2ee_machine_required' } });
      authenticatedOwnAccountId = accountId;
      // Home can't grant the consent itself: a proof the person wrote for another token, or none at all, opens nothing.
      const misboundToken = await oauthToken(accountId, { ...consent!, proofTokenId: randomUUID() });
      const unprovenToken = await oauthToken(accountId, consent);
      const unprovenGrant = (await db.accountApiToken.findUniqueOrThrow({ where: { id: connectedTokenId },
        select: { accessGrant: true } })).accessGrant as { oauth: Record<string, unknown> };
      expect(unprovenGrant.oauth).toMatchObject({ encryptedContent: 'via_home' });
      delete unprovenGrant.oauth.encryptedContentProof;
      await db.accountApiToken.update({ where: { id: connectedTokenId }, data: { accessGrant: unprovenGrant } });
      for (const unproven of [misboundToken, unprovenToken]) {
        openedArtifact = undefined;
        const before = pluginRuns;
        const refused = await call(unproven);
        expect(refused).toMatchObject({ isError: true, value: { errorCode: 'e2ee_machine_required' } });
        expect(await getOwn(unproven)).toMatchObject({ isError: true, value: { errorCode: 'e2ee_machine_required' } });
        expect(JSON.stringify(refused)).not.toContain('Social kit');
        expect(openedArtifact).toBeUndefined();
        expect(pluginRuns).toBe(before);
      }
      // An ordinary connection stays as before, and withdrawing the consent returns this one to it.
      openedArtifact = undefined;
      expect(await call(token)).toMatchObject({ isError: true, value: { errorCode: 'e2ee_machine_required' } });
      await auth.updateApiToken({ accountId, tokenId: consentedTokenId, oauthEncryptedContent: null });
      expect(await call(consented)).toMatchObject({ isError: true, value: { errorCode: 'e2ee_machine_required' } });
      expect(openedArtifact).toBeUndefined();
      expect(artifactRequests.some(request => request.hasInstalledBearer)).toBe(false);
    }
    const foreign = await createRotatedE2eeAccount({ seed: 55 });
    const beforeForeignCall = dispatchCount;
    expect(await call(await oauthToken(foreign.accountId))).toMatchObject({ isError: true, value: { errorCode: 'target_not_local' } });
    expect(dispatchCount).toBe(beforeForeignCall);
    // Shared with them, this Machine refuses their assistant before any reader, with or without their consent.
    await db.machineGrant.create({ data: { principalKind: 'account', machineId, accountId: foreign.accountId,
      accessLevel: 'admin', createdByAccountId: accountId } });
    // Refused before any proof is read, so a stand-in key serves for their app's.
    if (mode === 'e2ee') for (const consent of [undefined, { accountContentRoot: randomBytes(32) }]) {
      const shared = await oauthToken(foreign.accountId, consent);
      openedArtifact = undefined;
      const refused = await call(shared);
      expect(refused, String(Boolean(consent))).toMatchObject({ isError: true, value: { errorCode: 'target_not_local' } });
      expect(openedArtifact).toBeUndefined();
    }
    expect(artifactRequests.length).toBeGreaterThan(0);
    expect(artifactRequests.filter(request => request.hasBearer || !request.hasExecutionProof)).toEqual([]);
    expect(account.rotatedRoot).toEqual(retainedRoot);
    const history = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
      headers: { authorization: `Bearer ${token}` }, payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
        name: 'action_execute', arguments: { actionId: LOCAL_HISTORY_ACTION.status, machineId,
          input: { serverId: serverIdentityId, machineId, includeTotals: false } },
      } } }));
    expect(history.statusCode).toBe(200);
    const historyResult = history.json().result;
    expect(historyResult.isError, history.body).not.toBe(true);
    expect(JSON.parse(historyResult.content[0].text)).toEqual(historyStatus);
    expect(historyReads).toBe(1);
  } finally {
    daemon?.disconnect(); await io.close(); await app.close();
    restoreHttp?.(); vi.unstubAllGlobals(); vi.restoreAllMocks(); await sqlite.close();
  }
});
