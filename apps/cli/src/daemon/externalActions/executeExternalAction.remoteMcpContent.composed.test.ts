import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { Server } from 'socket.io';
import { io as connectSocket } from 'socket.io-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, FeaturesResponseSchema, MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { ExternalActionDaemonDispatchRequestSchema, openExternalActionResponseV2, sealExternalActionRequestV2 } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1, readExternalActionRequesterAccountContentDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { allowsApiTokenContentDelegation } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { resolveWorkspaceProjectKeyV1, WorkspaceRefV1WriteSchema, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, type ProjectAccountRowPayloadV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { prepareSessionOrganizationDisplayEnvelopeForAccountModeV1 } from '@happier-dev/protocol/sessions/organization/content';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { SocketRpcMachineAdmissionContextV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { ArtifactBodyEnvelopeV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { LOCAL_HISTORY_ACTION } from '@happier-dev/protocol/actions/specs/localHistoryActionIdsV1';
import { LocalHistoryStatusResultV1Schema } from '@happier-dev/protocol/storage/localHistoryV1';
import { createRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import type { Fastify as AppFastify } from '../../../../server/sources/app/api/types';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '../../../../server/sources/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '../../../../server/sources/testkit/rotatedAccount';
import { db } from '../../../../server/sources/storage/db';
import { auth } from '../../../../server/sources/app/auth/auth';
import { enableAuthentication } from '../../../../server/sources/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '../../../../server/sources/app/api/utils/enableSchemaValidation';
import { registerRemoteMcpRoutes } from '../../../../server/sources/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '../../../../server/sources/app/api/routes/mcp/remoteMcpTestWire';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { registerAccountEncryptionRoutes } from '../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountApiTokenManagementRoutes } from '../../../../server/sources/app/api/routes/auth/registerAccountApiTokenManagementRoutes';
import { registerAutomationActionIndexRoutes } from '../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { registerProjectAccountRowRoutes } from '../../../../server/sources/app/api/routes/projects/registerProjectAccountRowRoutes';
import { mutateProjectAccountRows } from '../../../../server/sources/app/projects/projectAccountRowService';
import { registerSessionOrganizationRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionOrganizationRoutes';
import { createExternalActionDaemonDispatcher, EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import { buildRpcMethodRoom } from '../../../../server/sources/app/api/socket/rpc/rpcMethodRoom';
import { currentAccountStoredContentCompatibilityHeaders, qualifyCurrentAccountStoredContentSocket } from '../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { encryptWithDataKey } from '@/api/encryption';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAccountArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createExternalActionAuthorizedRequestHeaders, verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import type { StoredCredentials } from '@/persistence';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';
import { createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { executeExternalAction } from './executeExternalAction';
import { projectInstalledAccountEncryption } from './installedAccountEncryption';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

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
  enableSchemaValidation(app);
  const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
  enableAuthentication(typed);
  const io = new Server({ transports: ['websocket'] });
  io.attach(app.server);
  let daemon: ReturnType<typeof connectSocket> | undefined;
  let restoreHttp: (() => void) | undefined;
  try {
    const account = await createRotatedE2eeAccount({ seed: 53 });
    const accountId = mode === 'plain' ? (await db.account.create({ data: { encryptionMode: 'plain' } })).id : account.accountId;
    if (mode === 'e2ee') await db.account.update({ where: { id: accountId }, data: { accountScopedWriteV2At: new Date(1) } });
    const machineId = randomUUID();
    const installationId = randomUUID();
    const installation = installationKeyPairFixture();
    await db.machine.create({ data: { id: machineId, accountId, installationId,
      installationPublicKey: Buffer.from(installation.ed25519PublicKey), installationMlDsa65PublicKey: Buffer.from(installation.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(Buffer.from(installation.publicKey)),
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
    registerAccountEncryptionRoutes(typed);
    registerAccountApiTokenManagementRoutes(typed);
    registerAutomationActionIndexRoutes(typed);
    registerSessionOrganizationRoutes(typed);
    registerProjectAccountRowRoutes(typed);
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
    const features = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true, board: { enabled: true } } },
      capabilities: { serverIdentity: { serverIdentityId } } });
    const artifacts = registerAccountArtifactRoutes(app, accountId, { encryptionMode: mode });
    const body = ArtifactBodyEnvelopeV1Schema.parse({ body: JSON.stringify(work) });
    artifacts.seed(artifactId,
      key.mode === 'plain' ? encodePlainArtifactStoredContent(header) : Buffer.from(encryptWithDataKey(header, key.dataKey)).toString('base64'),
      key.mode === 'plain' ? encodePlainArtifactStoredContent(body) : Buffer.from(encryptWithDataKey(body, key.dataKey)).toString('base64'),
      key.mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : key.dataEncryptionKey);
    const folderWrites: Array<{ hasBearer: boolean; hasExecutionProof: boolean }> = [];
    const modeReads: typeof folderWrites = [];
    const folderActionId = 'session.folders.create';
    const reorderActionId = 'session.folders.reorder';
    const projectRowsPath = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`;
    const projectRowsReads: Array<{ body: unknown; hasBearer: boolean; hasExecutionProof: boolean }> = [];
    let checkReadRefusals = false;
    let readRefusalStatuses: number[] = [];
    let injectingReadRefusals = false;
    const artifactRequests: Array<{ path: string; hasBearer: boolean; hasInstalledBearer: boolean; hasExecutionProof: boolean }> = [];
    // Observe after the real HTTP frame decoder restores the signed headers.
    app.addHook('preValidation', async request => {
      if (request.method === 'POST' && request.url === '/v2/session-organization/folders') {
        folderWrites.push({ hasBearer: request.headers.authorization !== undefined,
          hasExecutionProof: typeof request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'string' });
      }
      if (request.method === 'GET' && request.url === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        modeReads.push({ hasBearer: request.headers.authorization !== undefined,
          hasExecutionProof: typeof request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'string' });
      }
      if (!injectingReadRefusals && request.method === 'POST' && request.url === projectRowsPath) {
        projectRowsReads.push({ body: request.body, hasBearer: request.headers.authorization !== undefined,
          hasExecutionProof: typeof request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === 'string' });
      }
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
    let tryWrite = false;
    let childMachineId: string | undefined;
    const writeArtifactId = randomUUID();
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
      if (childMachineId) {
        await context.services.actions.execute({ pluginId: 'happier.design', localId: 'work/read' },
          { artifactId, metadataOnly: true }, { machineId: childMachineId });
        return;
      }
      if (tryWrite) {
        await context.services.actions.execute('artifact.create', { artifactId: writeArtifactId, header, body: JSON.stringify(work) });
        return;
      }
      // The installed plugin's metadata branch requires no encrypted content.
      openedArtifact = metadataOnly ? { items: [{ artifactId }] }
        : await context.services.actions.execute('artifact.get', { artifactId: selectedArtifactId });
    }, () => ({ serverIdentityId, materializationRef: { pluginId: 'happier.design', machineId,
      materializationId: 'mcp-design-fixture' } }), () => ({ serverId: serverIdentityId, machineId }),
    undefined, services, 'safe', undefined,
    { localId: 'work/read', surfaces: ['mcp', 'cli'], readOnly: true, onInput: input => {
      if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.artifactId !== 'string') {
        throw new Error('Expected captured Work read input');
      }
      selectedArtifactId = input.artifactId;
      metadataOnly = input.metadataOnly === true;
      tryWrite = input.tryWrite === true;
      childMachineId = typeof input.childMachineId === 'string' ? input.childMachineId : undefined;
    } });
    const lease: PluginRuntimeRegistryLease = { registry: runtime, source: 'ephemeral', durableRevision: -1, release: async () => {} };
    const invoke: ReturnType<typeof createDaemonExternalActionContributedInvoker> =
      createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease: async () => lease });
    const historyStatus = LocalHistoryStatusResultV1Schema.parse({ sources: [], keptDueAtMs: null });
    let historyReads = 0;
    const makePatExecutor = (credentials: StoredCredentials) => createCliActionExecutorFromCredentials({
      credentials, readCredentials: async () => credentials,
      serverId: serverIdentityId, serverIdentityId, serverApiUrl: address, machineId,
      externalActionMachineRequestPrivateKey: installation.secretKey, externalActionMachineInstallationId: installationId,
      pluginActionExecutionOwner: 'current_process', invokeContributedAction: invoke,
      machineActionDirectTargetTransport: { machineId, invoke: async (method, request) => {
        expect(method).toBe(LOCAL_HISTORY_ACTION.status);
        expect(request).toMatchObject({ machineId, includeTotals: false });
        historyReads += 1;
        return historyStatus;
      } } });
    const patExecutor = makePatExecutor(installed);
    const keylessPatExecutor = makePatExecutor({ token: bearer, encryption: null });
    let sealReadStatus: number | undefined;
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
      // The daemon can still open the outer request, but its Action executor has no installed content keys.
      const signedFolderAction = request.envelope.v === 2 && (
        request.actionId === folderActionId || request.actionId === reorderActionId
        || request.actionId === 'session.folders.list' || request.actionId === 'session.folder.set'
      );
      const selectedExecutor = signedFolderAction ? keylessPatExecutor : patExecutor;
      const result = await runWithServerHttpBaseUrl(address, () => executeExternalAction({
        ...request, currentMachineId: machineId, currentAccountId: authenticatedOwnAccountId, currentInstallationId: installationId,
        receivingCustody: { ...testAccountActionCustody, readInstalledAccountKeys: async () => mode === 'e2ee' ? installed : undefined },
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
        executor: selectedExecutor,
      }));
      if (request.actionId === folderActionId && signedFolderAction && request.executionAuthorization) {
        const authorization = request.executionAuthorization;
        const path = ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1;
        const sealRead = await app.inject({ method: 'GET', url: path,
          headers: createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId: folderActionId,
            target: authorization.binding.target, installationId, method: 'GET', path, privateKey: installation.secretKey }) });
        sealReadStatus = sealRead.statusCode;
      }
      if (request.actionId === reorderActionId && checkReadRefusals && request.executionAuthorization) {
        const authorization = request.executionAuthorization;
        injectingReadRefusals = true;
        try {
          readRefusalStatuses = await Promise.all([
            { kinds: ['workspace-ref'], serverId: 'foreign-home' },
            { kinds: ['workspace-ref', 'relationship-graph'], serverId: serverIdentityId },
          ].map(async body => {
            const response = await app.inject({ method: 'POST', url: projectRowsPath, payload: body,
              headers: createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId: reorderActionId,
                target: authorization.binding.target, installationId, method: 'POST', path: projectRowsPath,
                body, privateKey: installation.secretKey }) });
            return response.statusCode;
          }));
        } finally {
          injectingReadRefusals = false;
        }
      }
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
    const resource = 'https://home.happier.example/mcp';
    const scope = 'mcp:tools';
    const oauthToken = async (personId: string, consent?: Consent, allowContent = true) => {
      const tokenId = randomUUID();
      const person = await auth.createToken(personId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
      const verifier = 'mcp-content-pkce-verifier-abcdefghijklmnopqrstuvwxyz';
      const authorization = await app.inject({ method: 'POST', url: '/oauth/mcp/authorize', headers: { authorization: `Bearer ${person}` },
        payload: { decision: 'approve', response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
          scope, resource, grant: API_TOKEN_FULL_GRANT_V1,
          ...(consent ? { ...(allowContent ? { encrypted_content: 'via_home' } : {}), token_id: tokenId,
            encrypted_content_proof: createRemoteAssistantConsentProofV2({ accountContentRoot: consent.accountContentRoot,
              serverIdentityId, accountId: personId, tokenId: consent.proofTokenId ?? tokenId,
              grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource, scope, ...(allowContent ? { encryptedContent: 'via_home' } : {}) } } }) } : {}) } });
      expect(authorization.statusCode, authorization.body).toBe(200);
      const token = await app.inject({ method: 'POST', url: '/oauth/mcp/token', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ grant_type: 'authorization_code', code: authorization.json().code, redirect_uri: redirectUri,
          client_id: clientId, code_verifier: verifier, resource: 'https://home.happier.example/mcp' }).toString() });
      expect(token.statusCode, token.body).toBe(200);
      connectedTokenId = token.json().token_id;
      if (consent) expect(connectedTokenId).toBe(tokenId);
      return token.json().access_token as string;
    };
    const token = await oauthToken(accountId, ownConsent(), false);
    const createFolder = async (accessToken: string, name: string) => {
      const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
        headers: { authorization: `Bearer ${accessToken}` }, payload: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: {
          name: 'action_execute', arguments: { actionId: folderActionId, machineId, input: { name } },
        } } }));
      expect(response.statusCode).toBe(200);
      const result = response.json().result;
      return { isError: result.isError === true, value: JSON.parse(result.content[0].text) };
    };
    const folderName = 'Private Release';
    const writer = mode === 'plain' ? token : await oauthToken(accountId, ownConsent());
    modeReads.length = 0;
    const created = await createFolder(writer, folderName);
    expect(created).toMatchObject({ isError: false, value: { folder: {
      displayState: { status: 'available', value: { name: folderName } },
    } } });
    const readStoredFolders = async () => {
      const stored = await app.inject({ method: 'GET', url: '/v2/session-organization?includeFolders=true',
        headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${bearer}` } });
      expect(stored.statusCode).toBe(200);
      return stored.json().snapshot.folders;
    };
    expect(await readStoredFolders()).toEqual([expect.objectContaining({
      folderId: created.value.folder.folderId, display: expect.objectContaining({ t: mode === 'plain' ? 'plain' : 'encrypted' }),
    })]);
    expect(folderWrites).toEqual([{ hasBearer: false, hasExecutionProof: true }]);
    expect(modeReads).toContainEqual({ hasBearer: false, hasExecutionProof: true });
    if (mode === 'e2ee') {
      expect(await createFolder(token, 'No consent')).toMatchObject({ isError: true,
        value: { errorCode: 'e2ee_machine_required' } });
      expect(await db.sessionOrganizationFolder.count({ where: { accountId } })).toBe(1);
      expect(folderWrites).toHaveLength(1);

      const tokenId = randomUUID();
      const contentPublicKey = Buffer.from(account.retiredContent.publicKey).toString('base64');
      const wrappingSecret = randomBytes(32);
      const access = await wrapApiTokenEncryptionAccessV2({
        context: { serverIdentityId, accountId, tokenId, contentPublicKey,
          accountXWingPublicKey: Buffer.from(account.currentRecipient.publicKey).toString('base64url') },
        wrappingSecret, contentPrivateKey: account.retiredContent.secretKey, contentRoot: account.rotatedRoot, randomBytes,
      });
      const seal = await app.inject({ method: 'GET', url: ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
        headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${bearer}` } });
      expect(seal.statusCode, seal.body).toBe(200);
      const recipient = await requireOwnAccountSealRecipientV1({ homeId: serverIdentityId,
        signedXWingRecipient: AccountEncryptionCurrentnessResponseSchema.parse(seal.json()).signedXWingRecipient,
        own: { accountId, xWingPublicKey: account.currentRecipient.publicKey } });
      const dataKey = randomBytes(32);
      const { recipientAccountId, ...keyEnvelope } = await sealAccountRecipientDataKey({ recipient,
        purpose: 'private-label', dataKey, randomBytes });
      const label = sealPrivateLabelV1({ mode, binding: { entity: 'account_api_token', field: 'label', id: tokenId },
        value: 'Folder writer', dataKey, randomBytes, recipients: [{ accountId: recipientAccountId, envelope: keyEnvelope }] });
      const pat = await auth.createApiToken({ accountId, tokenId, label, grant: API_TOKEN_FULL_GRANT_V1, encryption: { access } });
      const actionId = folderActionId;
      const apiFolderName = 'Signed Hotfixes';
      const binding = { serverIdentityId, accountId, credentialId: tokenId, actionId, requestId: randomUUID(),
        target: { kind: 'machine' as const, machineId } };
      const material = { type: 'contentRoot' as const, contentRoot: account.rotatedRoot };
      const envelope = sealExternalActionRequestV2({ binding,
        input: { name: apiFolderName, parentId: created.value.folder.folderId }, material, randomBytes,
        writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: 1 }),
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        apiTokenContentAccess: { contentPublicKey, wrappingSecret: wrappingSecret.toString('base64url') },
      });
      modeReads.length = 0;
      const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
        headers: { authorization: `Bearer ${pat.token}` }, payload: envelope });
      expect(response.statusCode, response.body).toBe(200);
      const result = openExternalActionResponseV2({ envelope: response.json(), binding, material, request: envelope });
      expect(result).toMatchObject({ ok: true, result: { folder: { parentId: created.value.folder.folderId,
        displayState: { status: 'available', value: { name: apiFolderName } } } } });
      expect(await readStoredFolders()).toEqual(expect.arrayContaining([expect.objectContaining({
        parentFolderId: created.value.folder.folderId, display: expect.objectContaining({ t: 'encrypted' }),
      })]));
      expect(await db.sessionOrganizationFolder.count({ where: { accountId } })).toBe(2);
      expect(folderWrites).toEqual(Array(2).fill({ hasBearer: false, hasExecutionProof: true }));
      expect(modeReads).toContainEqual({ hasBearer: false, hasExecutionProof: true });
      expect(modeReads.some(read => read.hasBearer)).toBe(false);
      expect(sealReadStatus).toBe(200);

      const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: 1 });
      const parentFolderId = created.value.folder.folderId;
      const retained = ['retained-first', 'retained-second'] as const;
      for (const [index, folderId] of retained.entries()) {
        const display = prepareSessionOrganizationDisplayEnvelopeForAccountModeV1({
          envelope: { t: 'plain', v: { name: folderId } }, accountMode: mode, material, writePolicy, randomBytes,
        });
        const seeded = await app.inject({ method: 'POST', url: '/v2/session-organization/folders',
          headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${bearer}` },
          payload: { folderId, folderKey: folderId, parentFolderId, parentFolderKey: parentFolderId,
            sortKey: String(index + 1).padStart(8, '0'), display },
        });
        expect(seeded.statusCode, seeded.body).toBe(200);
      }
      const beforeReorder = folderWrites.length;
      const reorderBinding = { ...binding, actionId: reorderActionId, requestId: randomUUID() };
      const reorderRequest = sealExternalActionRequestV2({ binding: reorderBinding,
        input: { folderId: retained[1], beforeFolderId: retained[0] }, material, randomBytes, writePolicy,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        apiTokenContentAccess: { contentPublicKey, wrappingSecret: wrappingSecret.toString('base64url') },
      });
      const reorder = await app.inject({ method: 'POST', url: `/v1/actions/${reorderActionId}`,
        headers: { authorization: `Bearer ${pat.token}` }, payload: reorderRequest });
      expect(reorder.statusCode, reorder.body).toBe(200);
      expect(openExternalActionResponseV2({ envelope: reorder.json(), binding: reorderBinding, material, request: reorderRequest }))
        .toMatchObject({ ok: true, result: { folderId: retained[1] } });
      expect(folderWrites.slice(beforeReorder)).toEqual([{ hasBearer: false, hasExecutionProof: true }]);
      const reordered = await db.sessionOrganizationFolder.findMany({
        where: { accountId, id: { in: [...retained] } }, orderBy: { sortKey: 'asc' }, select: { id: true },
      });
      expect(reordered.map(row => row.id)).toEqual([retained[1], retained[0]]);

      if (custody === 'contentRoot') {
        const executeFolderAction = async (actionId: 'session.folders.list' | 'session.folder.set', input: unknown, grantContent: boolean) => {
          const actionBinding = { ...binding, actionId, requestId: randomUUID() };
          const demand = readExternalActionRequesterAccountContentDemandV1({ actionId, input, target: actionBinding.target });
          const request = sealExternalActionRequestV2({
            binding: actionBinding, input, material, randomBytes, writePolicy,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            ...(grantContent && allowsApiTokenContentDelegation(demand, true) ? {
              apiTokenContentAccess: { contentPublicKey, wrappingSecret: wrappingSecret.toString('base64url') },
            } : {}),
          });
          const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
            headers: { authorization: `Bearer ${pat.token}` }, payload: request });
          expect(response.statusCode, response.body).toBe(200);
          return openExternalActionResponseV2({ envelope: response.json(), binding: actionBinding, material, request });
        };
        expect.soft(await executeFolderAction('session.folders.list', {}, false)).toMatchObject({
          ok: true, result: { folders: expect.arrayContaining([expect.objectContaining({
            // A full token's sealed request already proves the Account key on the person's own computer.
            folderId: created.value.folder.folderId, displayState: { status: 'available', value: { icon: null, name: folderName } },
          })]) },
        });
        expect.soft(await executeFolderAction('session.folders.list', {}, true)).toMatchObject({
          ok: true, result: { folders: expect.arrayContaining([expect.objectContaining({
            folderId: created.value.folder.folderId, displayState: { status: 'available', value: { icon: null, name: folderName } },
          })]) },
        });

        const session = await db.session.create({
          data: { accountId, tag: randomUUID(), metadata: 'opaque', encryptionMode: mode },
        });
        const sessionIds = [session.id];
        const folderId = retained[0];
        const readAssignments = async () => {
          const response = await app.inject({ method: 'GET', url: `/v2/session-organization?assignmentSessionIds=${session.id}`,
            headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${bearer}` } });
          expect(response.statusCode, response.body).toBe(200);
          return response.json().snapshot.folderAssignments;
        };
        expect.soft(await executeFolderAction('session.folder.set', { sessionIds, folderId }, true)).toMatchObject({
          ok: true, result: { results: [{ sessionId: session.id, ok: true, folderId, previousFolderId: null }] },
        });
        expect.soft(await readAssignments()).toEqual([{ sessionId: session.id, folderId }]);
        expect.soft(await executeFolderAction('session.folder.set', { sessionIds, folderId: null }, false)).toMatchObject({
          ok: true, result: { results: [{ sessionId: session.id, ok: true, folderId: null, previousFolderId: folderId }] },
        });
        expect(await readAssignments()).toEqual([]);

        const rows = createProjectAccountRowCipherV1({ mode, material, writePolicy, randomBytes });
        const accepted: WorkspaceRefV1[] = [];
        const acceptCheckout = (rootPath: string, repository: string) => {
          const candidate = {
            id: randomUUID(), serverId: serverIdentityId, machineId, rootPath, createdAtMs: accepted.length + 1,
            repositoryIdentity: { kind: 'github' as const, deployment: 'https://github.com', repository },
          };
          const ref = WorkspaceRefV1WriteSchema.parse({
            ...candidate, projectKey: resolveWorkspaceProjectKeyV1(accepted, candidate),
          });
          accepted.push(ref);
          return ref;
        };
        const anchor = acceptCheckout('/repo/alpha', 'fixture/alpha');
        const checkoutRef = acceptCheckout('/repo/alpha-worktree', 'fixture/alpha');
        const foreignRef = acceptCheckout('/repo/beta', 'fixture/beta');
        expect(checkoutRef.projectKey).toBe(anchor.id);
        expect(checkoutRef.id).not.toBe(anchor.id);
        expect(foreignRef.projectKey).toBe(foreignRef.id);
        const alpha = { t: 'workspaceRef' as const, serverId: serverIdentityId, workspaceRefId: anchor.id };
        const checkout = { t: 'workspaceScope' as const, serverId: serverIdentityId, machineId, rootPath: checkoutRef.rootPath };
        const foreignCheckout = { ...checkout, rootPath: foreignRef.rootPath };
        const refs: ProjectAccountRowPayloadV1[] = accepted.map(ref => ({
          key: { kind: 'workspace-ref', serverId: ref.serverId, id: ref.id }, value: ref,
        }));
        refs.push({ key: { kind: 'relationship-graph' }, value: { relationships: [] } });
        expect(await mutateProjectAccountRows({ accountId, request: {
          topologyChange: true, expectedRefs: [], mutations: refs.map(row => ({
            key: row.key, content: rows.seal(row), expectedRevision: 'absent',
          })),
        } })).toMatchObject({ status: 'updated' });
        const movedFolderId = 'mixed-project-folder';
        const importedFolderId = 'mixed-imported-folder';
        const foreignFolderId = 'foreign-project-folder';
        for (const [folderId, workspace, sortKey] of [
          [movedFolderId, alpha, 'a2'], [importedFolderId, checkout, 'a1'], [foreignFolderId, foreignCheckout, 'a0'],
        ] as const) {
          const display = prepareSessionOrganizationDisplayEnvelopeForAccountModeV1({
            envelope: { t: 'plain', v: { name: folderId, workspace } },
            accountMode: mode, material, writePolicy, randomBytes,
          });
          const seeded = await app.inject({ method: 'POST', url: '/v2/session-organization/folders',
            headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${bearer}` },
            payload: { folderId, folderKey: folderId, parentFolderId: null, parentFolderKey: null, sortKey, display },
          });
          expect(seeded.statusCode, seeded.body).toBe(200);
        }
        const reorder = async (beforeFolderId: string) => {
          const reorderBinding = { ...binding, actionId: reorderActionId, requestId: randomUUID() };
          const reorderRequest = sealExternalActionRequestV2({ binding: reorderBinding,
            input: { folderId: movedFolderId, beforeFolderId }, material, randomBytes, writePolicy,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            apiTokenContentAccess: { contentPublicKey, wrappingSecret: wrappingSecret.toString('base64url') },
          });
          const reply = await app.inject({ method: 'POST', url: `/v1/actions/${reorderActionId}`,
            headers: { authorization: `Bearer ${pat.token}` }, payload: reorderRequest });
          expect(reply.statusCode, reply.body).toBe(200);
          return openExternalActionResponseV2({ envelope: reply.json(), binding: reorderBinding, material, request: reorderRequest });
        };
        const beforeReorder = folderWrites.length;
        expect(await reorder(foreignFolderId)).toMatchObject({ ok: false, errorCode: 'folder_not_found' });
        expect(folderWrites).toHaveLength(beforeReorder);
        checkReadRefusals = true;
        const reordered = await reorder(importedFolderId);
        checkReadRefusals = false;
        expect(reordered).toMatchObject({ ok: true, result: { folderId: movedFolderId } });
        expect(folderWrites.slice(beforeReorder)).toEqual([{ hasBearer: false, hasExecutionProof: true }]);
        const scopedRead = { body: { kinds: ['workspace-ref'], serverId: serverIdentityId },
          hasBearer: false, hasExecutionProof: true };
        expect(projectRowsReads).toEqual([scopedRead, scopedRead]);
        expect(readRefusalStatuses).toEqual([401, 401]);

        const stored = await db.sessionOrganizationFolder.findUniqueOrThrow({ where: { id: movedFolderId } });
        expect(stored.sortKey).not.toBeNull();
        expect(stored.sortKey! < 'a1').toBe(true);

        const beforeOAuthReorder = folderWrites.length;
        const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
          headers: { authorization: `Bearer ${writer}` }, payload: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: {
            name: 'action_execute', arguments: { actionId: reorderActionId, machineId,
              input: { folderId: importedFolderId, beforeFolderId: movedFolderId } },
          } } }));
        expect(response.statusCode).toBe(200);
        const oauthReorder = response.json().result;
        expect(JSON.parse(oauthReorder.content[0].text)).toMatchObject({ folderId: importedFolderId });
        expect(folderWrites.slice(beforeOAuthReorder)).toEqual([{ hasBearer: false, hasExecutionProof: true }]);
        expect(projectRowsReads).toEqual([scopedRead, scopedRead, scopedRead]);
        const imported = await db.sessionOrganizationFolder.findUniqueOrThrow({ where: { id: importedFolderId } });
        expect(imported.sortKey! < stored.sortKey!).toBe(true);
      }

    }
    const call = async (accessToken: string, id = artifactId, metadataOnly = false) => {
      openedArtifact = undefined;
      const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
        headers: { authorization: `Bearer ${accessToken}` }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'action_execute', arguments: { actionId: 'action.invoke', machineId,
            input: { action: { pluginId: 'happier.design', localId: 'work/read' }, input: { artifactId: id, metadataOnly } } },
        } } }));
      expect(response.statusCode).toBe(200);
      const result = (readRemoteMcpTestResponse(response) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result;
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

      const pat = await auth.createApiToken({
        accountId, tokenId: randomUUID(),
        label: await preparePlainAccountApiTokenLabel(accountId, 'Qualified Design reader'),
        grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['happier.design/actions/work/read'] } },
      });
      const invokeWork = async (metadataOnly: boolean, options?: { writeToken?: string; childMachineId?: string }) => {
        openedArtifact = undefined;
        const response = await app.inject({
          method: 'POST', url: '/v1/actions/action.invoke', headers: { authorization: `Bearer ${options?.writeToken ?? pat.token}` },
          payload: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId },
            input: { action: { pluginId: 'happier.design', localId: 'work/read' }, input: { artifactId, metadataOnly, tryWrite: options?.writeToken !== undefined, childMachineId: options?.childMachineId } } },
        });
        expect(response.statusCode).toBe(200);
        return response.json().execution;
      };
      expect(await invokeWork(true)).toMatchObject({ ok: true });
      expect(openedArtifact).toEqual({ items: [{ artifactId }] });
      expect.soft(await invokeWork(false)).toMatchObject({ ok: true });
      expect.soft(openedArtifact).toMatchObject({ artifact: { header, body: JSON.stringify(work) } });

      expect.soft(await invokeWork(false, { childMachineId: randomUUID() })).toMatchObject({ ok: false,
        errorCode: 'credential_scope_denied', details: { reason: 'target_not_granted', actionId: 'happier.design/actions/work/read' } });
      expect(openedArtifact).toBeUndefined();

      const patWithWrite = await auth.createApiToken({
        accountId, tokenId: randomUUID(),
        label: await preparePlainAccountApiTokenLabel(accountId, 'Reader with independent Artifact create'),
        grant: { ...API_TOKEN_FULL_GRANT_V1,
          actions: { families: [], ids: ['happier.design/actions/work/read', 'artifact.create'] } },
      });
      expect(await invokeWork(false, { writeToken: patWithWrite.token })).toMatchObject({ ok: false,
        errorCode: 'credential_scope_denied', details: { reason: 'action_not_granted', actionId: 'artifact.create' } });
      expect(artifacts.read(writeArtifactId)).toBeUndefined();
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
        const answer = (readRemoteMcpTestResponse(response) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result;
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
        const refusal = { isError: true, value: { errorCode: 'client_required',
          message: 'This assistant connection needs to be saved again. Open it in Happier and save its access.' } };
        expect(refused).toMatchObject(refusal);
        expect(await getOwn(unproven)).toMatchObject(refusal);
        expect(JSON.stringify(refused)).not.toContain('Social kit');
        expect(openedArtifact).toBeUndefined();
        expect(pluginRuns).toBe(before);
      }
      // An ordinary connection stays as before, and withdrawing the consent returns this one to it.
      openedArtifact = undefined;
      expect(await call(token)).toMatchObject({ isError: true, value: { errorCode: 'e2ee_machine_required' } });
      const oauthEncryptedContentProof = createRemoteAssistantConsentProofV2({ accountContentRoot: consent!.accountContentRoot,
        serverIdentityId, accountId, tokenId: consentedTokenId,
        grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource, scope } } });
      await auth.updateApiToken({ accountId, tokenId: consentedTokenId, oauthEncryptedContent: null, oauthEncryptedContentProof });
      expect(await call(consented)).toMatchObject({ isError: true, value: { errorCode: 'e2ee_machine_required' } });
      expect(openedArtifact).toBeUndefined();
      expect(artifactRequests.some(request => request.hasInstalledBearer)).toBe(false);
    }
    const foreign = await createRotatedE2eeAccount({ seed: 55 });
    const beforeForeignCall = dispatchCount;
    const foreignToken = await oauthToken(foreign.accountId);
    expect(await call(foreignToken)).toMatchObject({ isError: true, value: { errorCode: 'target_not_local' } });
    const beforeForeignWrite = folderWrites.length;
    expect(await createFolder(foreignToken, 'Foreign Folder')).toMatchObject({ isError: true, value: { errorCode: 'target_not_local' } });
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
      expect(await createFolder(shared, 'Shared Machine Folder')).toMatchObject({ isError: true,
        value: { errorCode: 'target_not_local' } });
    }
    expect(folderWrites).toHaveLength(beforeForeignWrite);
    expect(await db.sessionOrganizationFolder.count({ where: { accountId: foreign.accountId } })).toBe(0);
    expect(artifactRequests.length).toBeGreaterThan(0);
    expect(artifactRequests.filter(request => request.hasBearer || !request.hasExecutionProof)).toEqual([]);
    expect(account.rotatedRoot).toEqual(retainedRoot);
    const history = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
      headers: { authorization: `Bearer ${token}` }, payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: {
        name: 'action_execute', arguments: { actionId: LOCAL_HISTORY_ACTION.status, machineId,
          input: { serverId: serverIdentityId, machineId, includeTotals: false } },
      } } }));
    expect(history.statusCode).toBe(200);
    const historyResult = (readRemoteMcpTestResponse(history) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result;
    expect(historyResult.isError, history.body).not.toBe(true);
    expect(JSON.parse(historyResult.content[0].text)).toEqual(historyStatus);
    expect(historyReads).toBe(1);
  } finally {
    daemon?.disconnect(); await io.close(); await app.close();
    restoreHttp?.(); vi.unstubAllGlobals(); vi.restoreAllMocks(); await sqlite.close();
  }
}, 120_000);
