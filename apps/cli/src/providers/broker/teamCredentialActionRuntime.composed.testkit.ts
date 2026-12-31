import { installationXWingPublicKeyFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { plainShareAdmission } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { expect, onTestFinished, vi } from 'vitest';
import nacl from 'tweetnacl';
import { once } from 'node:events';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, AccountRefreshCredentialResponseV1Schema } from '@happier-dev/protocol/auth/refreshCredential';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { configuration } from '@/configuration';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { fetchAccountProfile } from '@/api/accountProfile';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { authorizeMachineRpcRequest, readMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createInstalledAccountActionCustody, projectInstalledAccountEncryption } from '@/daemon/externalActions/installedAccountEncryption';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '@/daemon/connectedServices/qualifiedConnectedAccountDaemonPersistence';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { createMachineDataEncryptionKeyV1, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { encodePluginUiArtifactArchiveBodyV1 } from '@happier-dev/protocol/plugins/ui';
import { readDeclaredPackageAssetsV1 } from '@happier-dev/protocol/plugins/availability/packageAssetV1';
import { buildAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import * as railway from '../../../../../packages/plugins/deploy-railway/src/index';
import { PLUGIN as RAILWAY_MACHINE_PLUGIN, PLUGIN_MANIFEST as RAILWAY_MACHINE } from '../../../../../packages/plugins/machine-railway/src/manifest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { ProviderBrokerActionAdmissionResponseV3Schema, PROVIDER_BROKER_REQUEST_ADMISSION_HTTP_PATH_V1,
  type ProviderBrokerActionOpenRequestV3, type ProviderBrokerActionOpenResponseV3 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { openTeamCredentialProviderBroker } from '@/api/client/providerBrokerApi';
import { createConnectedServiceCredentialApi } from '@/api/client/connectedServiceCredentialApi';
import { resolveQualifiedConnectedAccountAtomicV4Negotiation, listQualifiedConnectedAccountsV4,
  listQualifiedConnectedAccountGroupsV4, readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { startNativeMachineIrohFixture } from '@/testkit/machines/nativeMachineIroh.testkit';
import { createProviderBrokerMachineCarrierTunnelOpen } from '@/daemon/peer/iroh/providerBrokerMachineCarrierTunnelOpen';
import { startPeerMediationLoopbackServer } from '@/daemon/peer/mediation/loopback/server';
import { startDaemonProviderBrokerRuntime } from './daemonProviderBrokerRuntime';
import { createTeamCredentialBrokerSourceOwner } from './teamCredentialBrokerSourceOwner';
import { createTeamCredentialBrokerActionExecutor } from './teamCredentialActionExecution';
import { withTeamCredentialActionRuntime } from './teamCredentialActionRuntime';
import { logger } from '@/ui/logger';
import { createTeamCredentialBrokerActionPurposeExecutor } from './teamCredentialActionClient';
import { projectConnectedAccountActionFormOptions } from '@happier-dev/cli-common/connectedAccounts';
import { connectedAccountActionFormSelectionV1JsonSchema } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';

const brokerProvider = vi.hoisted(() => ({ requests: [] as Array<{ authorization: string | null; body: string | undefined }> }));
const railwayProvider = vi.hoisted(() => ({
  workspaceAvailable: true,
  requests: [] as Array<{ authorization: string | null; operation: 'workspaces' | 'projectCreate'; variables: unknown }>,
  fetch(init?: { headers?: HeadersInit; body?: unknown }) {
    const body = typeof init?.body === 'string' ? init.body
      : init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : undefined;
    if (!body) throw new Error('Expected Railway GraphQL JSON');
    const { query, variables } = JSON.parse(body);
    const operation = query.includes('workspaces') ? 'workspaces' : 'projectCreate';
    const workspace = { id: 'railway-workshop', name: 'Workshop' };
    if (operation === 'projectCreate' && !query.includes('projectCreate')) throw new Error('Unexpected Railway GraphQL operation');
    railwayProvider.requests.push({ authorization: new Headers(init?.headers).get('authorization'), operation, variables });
    const data = operation === 'workspaces'
      ? { me: { workspaces: railwayProvider.workspaceAvailable ? [workspace] : [] }, externalWorkspaces: [] }
      : { projectCreate: { id: 'railway-orders', name: 'Orders', workspaceId: workspace.id,
        baseEnvironment: null, environments: { edges: [{ node: { id: 'railway-production', name: 'production' } }] } } };
    return Response.json({ data });
  },
}));
// Home and the native carrier remain real. Only the external cloud HTTP API is substituted.
vi.mock('undici', async importOriginal => {
  const original = await importOriginal<typeof import('undici')>();
  return { ...original, fetch: async (url: Parameters<typeof original.fetch>[0], init?: Parameters<typeof original.fetch>[1]) => {
    if (String(url) === 'https://backboard.railway.com/graphql/v2') return railwayProvider.fetch({ headers: init?.headers as HeadersInit, body: init?.body });
    if (new URL(String(url)).origin !== 'https://cloud.example.test') return await original.fetch(url, init);
    brokerProvider.requests.push({ authorization: new Headers(init?.headers as HeadersInit).get('authorization'),
      body: typeof init?.body === 'string' ? init.body : undefined });
    return Response.json({ region: 'eu', requesterVisible: true });
  } };
});


export async function startTeamCredentialActionRuntimeFixture({ personalShare, railwayRole, requesterMode = 'plain' }: Readonly<{
  personalShare: boolean;
  railwayRole: 'member' | 'owner' | null;
  requesterMode?: 'plain' | 'e2ee';
}>) {
  const server = '../../../../server/sources/';
  const { createLightSqliteHarness, createAccountTokenForTests }: typeof import('../../../../server/sources/testkit/lightSqliteHarness') = await import(server + 'testkit/lightSqliteHarness');
  const { createAuthenticatedTestApp }: typeof import('../../../../server/sources/app/api/testkit/sqliteFastify') = await import(server + 'app/api/testkit/sqliteFastify');
  const { db }: typeof import('../../../../server/sources/storage/db') = await import(server + 'storage/db');
  const { createTeamDirectActionMaterialFixture }: typeof import('../../../../server/sources/app/teams/credentials/directActionMaterial.testkit') = await import(server + 'app/teams/credentials/directActionMaterial.testkit');
  const { registerTeamCredentialResourceRoutes }: typeof import('../../../../server/sources/app/teams/credentials/registerTeamCredentialResourceRoutes') = await import(server + 'app/teams/credentials/registerTeamCredentialResourceRoutes');
  const { registerExternalActionRoutes }: typeof import('../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes') = await import(server + 'app/api/routes/actions/registerExternalActionRoutes');
  const { registerQualifiedConnectedAccountCredentialRoutesV4 }: typeof import('../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4') = await import(server + 'app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4');
  const { accountRoutes }: typeof import('../../../../server/sources/app/api/routes/account/accountRoutes') = await import(server + 'app/api/routes/account/accountRoutes');
  const { featuresRoutes }: typeof import('../../../../server/sources/app/api/routes/features/featuresRoutes') = await import(server + 'app/api/routes/features/featuresRoutes');
  const { changesRoutes }: typeof import('../../../../server/sources/app/api/routes/changes/changesRoutes') = await import(server + 'app/api/routes/changes/changesRoutes');
  const { resolvePeerMediationGrantSigningConfig }: typeof import('../../../../server/sources/app/machines/peer/mediation/mintDirectRouteGrantV1') = await import(server + 'app/machines/peer/mediation/mintDirectRouteGrantV1');
  const { startTeamCredentialActionSocketPresence }: typeof import('../../../../server/sources/testkit/teamCredentialActionSocketPresence.testkit') = await import(server + 'testkit/teamCredentialActionSocketPresence.testkit');
  const { inTx }: typeof import('../../../../server/sources/storage/inTx') = await import(server + 'storage/inTx');
  const { readTeamCredentialDiscoveryInTx }: typeof import('../../../../server/sources/app/teams/credentials/resourceRead') = await import(server + 'app/teams/credentials/resourceRead');
  const { setTeamCredentialAudienceInTx }: typeof import('../../../../server/sources/app/teams/credentials/resourceAudience') = await import(server + 'app/teams/credentials/resourceAudience');
  // Home identity is process-scoped, including across this file's disposable databases.
  const homeId = 'srv_two_account_declared_action';
  const home = await createLightSqliteHarness({ tempDirPrefix: 'two-account-broker-', initAuth: true, initEncrypt: true, env: {
    HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
    HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1', HAPPIER_SERVER_IDENTITY_ID: homeId,
  } });
  let closePresence: (() => Promise<void>) | undefined;
  onTestFinished(async () => {
    try { await closePresence?.(); }
    finally { await home.close(); }
  });
  const encryptedRequester = requesterMode === 'e2ee' ? await (async () => {
    const { createEnrolledE2eeFixtureAccount }: typeof import('../../../../server/sources/testkit/accountEncryption') =
      await import(server + 'testkit/accountEncryption');
    return await createEnrolledE2eeFixtureAccount();
  })() : null;
  const manifest = railwayRole ? railway.manifest : PluginManifestV2Schema.parse({ schemaVersion: 2, id: 'example.cloud', version: '1.0.0',
    displayName: 'Cloud', engines: { happier: '>=0.0.0' }, runtime: { apiVersion: 1 },
    entrypoints: { daemon: './daemon.mjs' }, hostAccess: { required: [
      { id: 'cloud-api', capability: 'connectedAccounts', reason: 'Use the selected cloud account',
        scope: { serviceRefs: ['cloud'], operations: ['select', 'use'], materializationKinds: ['httpHeaders'] } },
      { id: 'cloud-http', capability: 'network', reason: 'Read cloud regions',
        scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://cloud.example.test' }], methods: ['GET'] } },
    ], optional: [] }, contributes: { connectedAccountDescriptors: [{ id: 'cloud', title: 'Cloud', authentication: {
      defaultModeId: 'api-key', modes: [{ id: 'api-key', kind: 'manual', outcomeReconciliation: 'none',
        fields: [{ id: 'token', title: 'API key', schema: { type: 'string' }, secret: true }] }],
    } }], actions: [{ id: 'options', title: 'Read cloud regions', scopes: ['global'], surfaces: ['cli', 'plugin'],
      dangerLevel: 'safe', execution: { target: 'daemon' }, hostAccess: ['cloud-api', 'cloud-http'],
      inputSchema: { type: 'object', properties: { region: { type: 'string' }, credentialRef: connectedAccountActionFormSelectionV1JsonSchema() },
        required: ['region', 'credentialRef'], additionalProperties: false },
      inputHints: { fields: [{ path: 'credentialRef', title: 'Cloud account', widget: 'select', connectedAccountOptions: true }] },
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'cloud-api' }],
      resultSchema: { type: 'object', properties: { region: { type: 'string' }, requesterVisible: { type: 'boolean' } },
        required: ['region', 'requesterVisible'], additionalProperties: false },
    }] } });
  const shared = await createTeamDirectActionMaterialFixture({ manifest, deliveryMode: 'brokered', homeServerIdentityId: homeId, personalShare,
    ...(encryptedRequester ? { recipientAccountId: encryptedRequester.id } : {}),
    ...(railwayRole ? { actionId: 'project-create', purposeId: 'cloud-api', serviceId: 'railway-account',
      servicePluginId: RAILWAY_MACHINE.id, authenticationModeId: 'token' } : {}),
  });
  if (!shared.broker) throw new Error('Missing real custodian Machine');
  if (railwayRole === 'owner') {
    await db.teamMembership.updateMany({ where: { teamId: shared.team.id, accountId: shared.recipient.id }, data: { role: 'owner' } });
  }
  const app = createAuthenticatedTestApp({ authentication: 'real' });
  registerTeamCredentialResourceRoutes(app);
  registerQualifiedConnectedAccountCredentialRoutesV4(app); accountRoutes(app); featuresRoutes(app); changesRoutes(app);
  const pluginPackages = resolve(import.meta.dirname, '../../../../../packages/plugins');
  let publishRailwayRelease: ((credentials: StoredCredentials) => Promise<void>) | undefined;
  if (railwayRole) {
    const { registerAccountSignInRoutes }: typeof import('../../../../server/sources/app/api/routes/auth/registerAccountSignInRoutes') =
      await import(server + 'app/api/routes/auth/registerAccountSignInRoutes');
    const { registerAccountSecurityRoutes }: typeof import('../../../../server/sources/app/api/routes/auth/registerAccountSecurityRoutes') =
      await import(server + 'app/api/routes/auth/registerAccountSecurityRoutes');
    const { registerAuthPingRoute }: typeof import('../../../../server/sources/app/api/routes/auth/registerAuthPingRoute') =
      await import(server + 'app/api/routes/auth/registerAuthPingRoute');
    const { registerRefreshCredentialRoute }: typeof import('../../../../server/sources/app/api/routes/auth/registerRefreshCredentialRoute') =
      await import(server + 'app/api/routes/auth/registerRefreshCredentialRoute');
    const { machinesRoutes }: typeof import('../../../../server/sources/app/api/routes/machines/machinesRoutes') =
      await import(server + 'app/api/routes/machines/machinesRoutes');
    registerAccountSignInRoutes(app);
    registerAccountSecurityRoutes(app);
    registerAuthPingRoute(app);
    registerRefreshCredentialRoute(app);
    machinesRoutes(app);
    const { artifactsRoutes }: typeof import('../../../../server/sources/app/api/routes/artifacts/artifactsRoutes') =
      await import(server + 'app/api/routes/artifacts/artifactsRoutes');
    const { registerAutomationActionIndexRoutes }: typeof import('../../../../server/sources/app/api/routes/automations/registerAutomationActionIndexRoutes') =
      await import(server + 'app/api/routes/automations/registerAutomationActionIndexRoutes');
    const { createPluginAvailabilityOperations }: typeof import('../../../../server/sources/app/plugins/availability/operations') =
      await import(server + 'app/plugins/availability/operations');
    const { registerPluginAvailabilityRoutes }: typeof import('../../../../server/sources/app/plugins/availability/routes') =
      await import(server + 'app/plugins/availability/routes');
    artifactsRoutes(app);
    registerAutomationActionIndexRoutes(app);
    const operations = createPluginAvailabilityOperations({
      resolveHostingCapability: () => ({ enabled: true, maxArtifactBytes: 10 * 1024 * 1024, maxAccountBytes: 50 * 1024 * 1024 }),
    });
    registerPluginAvailabilityRoutes(app, { operations });
    const projectRoot = join(pluginPackages, 'deploy-railway');
    const release = await buildAuthoredAccountActionRelease({
      manifest: railway.manifest, artifactId: 'account-runtime', accountArtifactId: crypto.randomUUID(),
      manifestExport: null, activateExport: 'activateAccount', archiveDigestCharacter: 'a',
      source: { manifest: railway.manifest, projectRoot, entryPath: join(projectRoot, 'src/accountRuntime.ts') },
    });
    publishRailwayRelease = async credentials => {
      for (const accountId of [shared.recipient.id, shared.custodian.id]) {
        await operations.publishRelease({ accountId, input: { facts: release.release, sourceClass: 'registryPackage' } });
        const intent = { desiredVersion: release.release.ref.version, offlineUiHosting: 'enabled', enabled: true, writableCollections: [] };
        await db.accountPluginIntent.upsert({ where: { accountId_pluginId: { accountId, pluginId: railway.manifest.id } },
          update: intent, create: { accountId, pluginId: railway.manifest.id, ...intent } });
        for (const slot of release.release.uiSlots) {
          const artifact = release.hostedArtifacts.find(candidate => candidate.graphArtifactId === slot.artifactId);
          if (!artifact) throw new Error('Missing compiled Railway Account artifact');
          const { header } = artifact.archive;
          const body = encodePluginUiArtifactArchiveBodyV1(artifact.archive.body);
          const stored = accountId === encryptedRequester?.id
            ? await createCredentialedAccountArtifactStore(credentials).prepareStoredEnvelope({ header, body })
            : { header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }),
              dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
          await operations.publishUiArtifact({ accountId, input: { release: release.release.ref, slot,
            accountArtifactId: crypto.randomUUID(), artifact: stored } });
        }
      }
    };
    railwayProvider.requests.length = 0;
    railwayProvider.workspaceAvailable = true;
    const realFetch = globalThis.fetch;
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => String(url) === 'https://backboard.railway.com/graphql/v2'
      ? Promise.resolve(railwayProvider.fetch(init)) : realFetch(url, init));
    onTestFinished(() => { fetchBoundary.mockRestore(); });
  }
  const homeRefusals: Array<{ path: string; status: number; code: unknown; phase: unknown }> = [];
  app.addHook('onSend', async (request, reply, payload) => {
    if (reply.statusCode >= 400 && typeof payload === 'string') {
      let code: unknown;
      let phase: unknown;
      try {
        const parsed = JSON.parse(payload);
        code = parsed.code ?? parsed.error ?? parsed.reasonCode;
        phase = parsed.authorizationRefusal;
      } catch { /* Only structured refusal codes belong in test diagnostics. */ }
      homeRefusals.push({ path: request.url.split('?')[0]!, status: reply.statusCode, code, phase });
    }
    return payload;
  });
  let directMaterialReads = 0;
  app.addHook('onRequest', async request => { if (request.url.endsWith('/direct-material')) directMaterialReads++; });
  const presence = startTeamCredentialActionSocketPresence(app);
  registerExternalActionRoutes(app);
  closePresence = async () => { try { await presence.close(); } finally { await app.close(); } };
  const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  const recipientToken = await createAccountTokenForTests(shared.recipient.id, { kind: 'account', authority: 'present_user',
    ...(encryptedRequester ? { signIn: 'new' } : {}) });
  const requesterSignIn = encryptedRequester ? await (async () => {
    const response = await fetch(`${serverUrl}${ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1}`, {
      method: 'POST', headers: { authorization: `Bearer ${recipientToken}` },
    });
    return AccountRefreshCredentialResponseV1Schema.parse(await response.json());
  })() : null;
  const recipientCredentials = encryptedRequester && requesterSignIn
    ? { ...requesterSignIn, encryption: encryptedRequester.cliEncryption }
    : { token: recipientToken, encryption: null };
  if (publishRailwayRelease) await runWithServerHttpBaseUrl(serverUrl, () => publishRailwayRelease(recipientCredentials));
  const custodianCredentials = { token: await createAccountTokenForTests(shared.custodian.id, { kind: 'account', authority: 'present_user' }), encryption: null } as const;
  const directory = await mkdtemp(join(tmpdir(), 'two-account-broker-runtime-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const source = await startNativeMachineIrohFixture(join(directory, 'requester'));
  const target = await startNativeMachineIrohFixture(join(directory, 'custodian'));
  const identityPath = join(directory, 'requester-installation.json');
  const identity = await readOrCreateInstallationIdentity(identityPath);
  const keys = { publicKey: Buffer.from(identity.publicKey, 'base64url'), secretKey: Buffer.from(identity.privateKey, 'base64url') };
  const installationId = identity.installationId;
  if (railwayRole) {
    const originalInstallationFile = configuration.installationIdentityFile;
    if (!Reflect.set(configuration, 'installationIdentityFile', identityPath)) throw new Error('Could not configure the test installation');
    onTestFinished(() => { Reflect.set(configuration, 'installationIdentityFile', originalInstallationFile); });
  }
  const installationXWingPublicKey = railwayRole
    ? Buffer.from(await readInstallationXWingPublicKey(identity, identityPath), 'base64url')
    : installationXWingPublicKeyFixture(keys.publicKey);
  const custodianKeys = nacl.sign.keyPair();
  const custodianInstallationId = crypto.randomUUID();
  const machineEncryption = encryptedRequester ? createMachineDataEncryptionKeyV1({
    contentRoot: encryptedRequester.cliEncryption.contentRoot, randomBytes: nacl.randomBytes,
  }) : null;
  const encryptedMachine = machineEncryption && encryptedRequester ? {
    dataEncryptionKey: Buffer.from(machineEncryption.dataEncryptionKey),
    metadata: createMachineContentCodec({ encryptionMode: 'e2ee', ...machineEncryption })
      .encodeStored(decodePlainMachineStoredContent(shared.machine.metadata)),
    installationKeySelfBindingV1: Buffer.from(sealMachineInstallationKeySelfBindingV1({
      contentRoot: encryptedRequester.cliEncryption.contentRoot, randomBytes: nacl.randomBytes,
      target: { homeId, accountId: shared.recipient.id, machineId: shared.machine.id, installationId,
        installationPublicKey: keys.publicKey, installationXWingPublicKey },
    }), 'base64'),
  } : {};
  await db.machine.update({ where: { id: shared.machine.id }, data: { installationId, installationPublicKey: keys.publicKey, installationXWingPublicKey,
    ...encryptedMachine,
    operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
      ...(railwayRole ? { externalActionExecutionAuthorization: { protocolVersions: [1] } } : {}),
      irohMachineEndpoint: { protocolVersions: [1], ...source.endpoint },
    } } });
  await db.machine.update({ where: { id: shared.broker.id }, data: { installationId: custodianInstallationId,
    installationPublicKey: custodianKeys.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(custodianKeys.publicKey), operationProtocolCapabilitiesRevision: 1,
    operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1, 3] }, irohMachineEndpoint: { protocolVersions: [1], ...target.endpoint } } } });
  const requesterSocket = await presence.connect({ baseUrl: serverUrl, accountId: shared.recipient.id,
    machineId: shared.machine.id, installationId, keys });
  await presence.connect({ baseUrl: serverUrl, accountId: shared.custodian.id,
    machineId: shared.broker.id, installationId: custodianInstallationId, keys: custodianKeys });
  const signing = resolvePeerMediationGrantSigningConfig(process.env);
  if (!signing.ok) throw new Error('Real Home route signing capability unavailable');
  const trustRoots = [signing.capability];
  const openTunnel = createProviderBrokerMachineCarrierTunnelOpen({ accountId: shared.recipient.id,
    localMachineId: shared.machine.id, runtime: source, resolveTrustRoots: () => trustRoots });
  let opened: Extract<ProviderBrokerActionOpenResponseV3, { ok: true }> | undefined;
  let activeOpen: ProviderBrokerActionOpenResponseV3 | undefined;
  let homeOpenAttempts = 0;
  let homeAdmissionAttempts = 0;
  let opening: { request: ProviderBrokerActionOpenRequestV3; requestHeaders: Readonly<Record<string, string>> } | undefined;
  const cleanupDiagnostics: Parameters<typeof logger.warnLocalFile>[] = [];
  if (!railwayRole) {
    const cleanupDiagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation((...args) => { cleanupDiagnostics.push(args); });
    onTestFinished(() => { cleanupDiagnostic.mockRestore(); });
  }
  const brokerExecute = createTeamCredentialBrokerActionPurposeExecutor({ initiatorMachineId: shared.machine.id,
    openTunnel: async request => {
      const tunnel = await openTunnel(request);
      if (railwayRole) return tunnel;
      return { ...tunnel, close: async () => {
        await tunnel.close();
        throw new Error('injected tunnel cleanup failure');
      } };
    },
    openBroker: async (request, signal, requestHeaders) => {
      homeOpenAttempts++;
      const result = await openTeamCredentialProviderBroker({ token: recipientCredentials.token, serverBaseUrl: serverUrl,
        request, signal, requestHeaders });
      if (result.ok && !railwayRole) {
        opened = result;
        opening = { request, requestHeaders };
        activeOpen = await openTeamCredentialProviderBroker({ token: recipientCredentials.token, serverBaseUrl: serverUrl,
          request, signal, requestHeaders });
      }
      return result;
    } });
  const moduleSource = `let invocations = 0;
export function readActionInvocationCount() { return invocations; }
export function activate(api) {
api.connectedAccounts.register('cloud', {
  authentication: { modes: { 'api-key': { kind: 'manual', async complete() { return { status: 'connected', accountId: 'cloud', displayName: 'Cloud', scopes: [] }; } } } },
  async refresh() { return { status: 'unavailable' }; }, async revoke() { return { status: 'remoteUnsupported' }; },
  async status() { return { status: 'connected', displayName: 'Cloud' }; },
  async materialize(request, context) { const token = await context.credentials.get('token', { signal: context.signal });
    return { kind: 'httpHeaders', headers: { authorization: 'Bearer ' + token } }; }
});
api.actions.register('options', async (input, context) => {
  invocations++;
  const material = await context.services.connectedAccounts.materialize('cloud-api', { kind: 'httpHeaders', origin: 'https://cloud.example.test', headerNames: ['authorization'] });
  const response = await context.services.http.request({ url: 'https://cloud.example.test/regions?region=' + input.region, method: 'GET', headers: material.headers }, { signal: context.signal });
  return JSON.parse(new TextDecoder().decode(response.body));
});
}`;
  const readRailwayPluginFiles = async (declaredManifest: typeof railway.manifest | typeof RAILWAY_MACHINE, folder: string) => {
    const assets = readDeclaredPackageAssetsV1(declaredManifest);
    if (!assets) throw new Error('Invalid authored Railway package assets');
    const files = await Promise.all(assets.map(async ({ path }) => [path, await readFile(join(pluginPackages, folder, path))] as const));
    return { ...Object.fromEntries(files), [requireDaemonEntrypoint(declaredManifest)]: 'export {};' };
  };
  const railwayPlugins = railwayRole ? [
    { manifest: railway.manifest, files: await readRailwayPluginFiles(railway.manifest, 'deploy-railway'),
      instantiateCommittedModule: () => ({ activate: railway.activate }) },
    { manifest: RAILWAY_MACHINE, files: await readRailwayPluginFiles(RAILWAY_MACHINE, 'machine-railway'),
      instantiateCommittedModule: () => ({ activate: RAILWAY_MACHINE_PLUGIN.activate }) },
  ] : null;
  const createRuntime = async (credentials: typeof recipientCredentials, machineId: string, name: string, requester: boolean) => {
    const happyHomeDir = join(directory, name);
    const controller = createPluginReloadController({ happyHomeDir });
    onTestFinished(() => controller.shutdown());
    const credentialApi = createConnectedServiceCredentialApi(credentials);
    const getAccountEncryptionMode = () => runWithServerHttpBaseUrl(serverUrl, () => credentialApi.getAccountEncryptionMode());
    const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials, getAccountEncryptionMode,
      secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(credentials) }) });
    const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials, reloadController: controller,
      getAccountEncryptionMode, configuration: persistence.configuration });
    const purposes = createDaemonConnectedAccountPurposeBindingRuntime({ establishedRuntimeOwner: established,
      credentialOwnerAccountId: requester ? shared.recipient.id : shared.custodian.id, workerMachineId: machineId,
      qualifiedApi: {
        listAccountsForServices: (services, signal) => listQualifiedConnectedAccountsV4({ token: credentials.token, services, signal }),
        listAccounts: (service, signal) => listQualifiedConnectedAccountsV4({ token: credentials.token, service, signal }),
        listGroups: (service, signal) => listQualifiedConnectedAccountGroupsV4({ token: credentials.token, service, signal }),
        readGroup: (group, signal) => readQualifiedConnectedAccountGroupV4({ token: credentials.token, group, signal }),
      },
      reloadController: controller, resolveQualifiedConnectedAccountV4Support: async () => resolveQualifiedConnectedAccountAtomicV4Negotiation(
        await fetchServerFeaturesSnapshot({ serverUrl, token: credentials.token })),
      ...(requester ? { executeTeamCredentialBrokerAction: brokerExecute } : {}) });
    const runtime = await runWithServerHttpBaseUrl(serverUrl, () => createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir, controller,
      plugins: railwayPlugins ?? [{ manifest, files: { 'daemon.mjs': moduleSource } }],
      resolveContributes: async homeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
        loadResult: await loadInstalledPlugins({ happyHomeDir: homeDir }), provenance: 'external' })),
      runtimeOptions: { connectedAccounts: purposes.owner, actionFormConnectedAccounts: purposes,
        ...(railwayRole ? { resolveCurrentMachineId: () => machineId,
          deploymentAccountExecution: { credentials, serverUrl, serverId: homeId, serverIdentityId: homeId, machineId,
            connectedAccountPurposes: purposes, isCurrent: async () => true },
          ...(requester ? { executeTeamCredentialBrokerAction: brokerExecute } : {}),
        } : {}),
        scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() } },
    }));
    onTestFinished(runtime.dispose);
    return { ...runtime, purposes };
  };
  const recipient = await createRuntime(recipientCredentials, shared.machine.id, 'requester-plugin', true);
  const custodian = await createRuntime(custodianCredentials, shared.broker.id, 'custodian-plugin', false);
  const unreachable = async (): Promise<never> => { throw new Error('V3 must not invoke the unrelated V1 inference port'); };
  const broker = await startDaemonProviderBrokerRuntime({ shareAdmission: plainShareAdmission(), machineId: shared.broker.id, resolveTrustRoots: () => trustRoots,
    nowMs: Date.now, createRequestId: crypto.randomUUID, resolveRequestPolicy: unreachable, admitRequest: unreachable,
    authorizeModelCatalog: unreachable,
    sourceOwner: createTeamCredentialBrokerSourceOwner({ machineId: shared.broker.id, custody: { retire: unreachable },
      selectConnectedServicesSourceMember: unreachable, openConnectedServicesSource: unreachable, openProviderConnectionSource: unreachable }),
    actionOperations: { execute: createTeamCredentialBrokerActionExecutor({ purposeBindings: custodian.purposes,
      withRuntime: async (read, request) => await runWithServerHttpBaseUrl(serverUrl, () => withTeamCredentialActionRuntime({
        native: custodian.lease, action: request.action,
        account: { purposeBindings: custodian.purposes, signal: request.signal, accountExecution: { credentials: custodianCredentials,
          serverId: homeId, serverIdentityId: homeId, serverUrl, machineId: shared.broker.id, isCurrent: async () => !request.signal.aborted } },
      }, registry => {
        // Daemon Actions run in the leased native registry, never a composed Account host.
        if (!railwayRole) expect(registry).toBe(custodian.lease.registry);
        return read(registry);
      })) }),
      admit: async (request, signal) => {
        homeAdmissionAttempts++;
        const response = await fetch(`${serverUrl}${PROVIDER_BROKER_REQUEST_ADMISSION_HTTP_PATH_V1}`, {
          method: 'POST', headers: { authorization: `Bearer ${custodianCredentials.token}`, 'content-type': 'application/json' },
          body: JSON.stringify(request), signal });
        return ProviderBrokerActionAdmissionResponseV3Schema.parse(await response.json());
      } },
  });
  onTestFinished(broker.close);
  const admission = await startPeerMediationLoopbackServer({ nowMs: Date.now, trustRoots,
    endpointExpiresAt: Date.now() + 300_000, expected: { accountId: shared.custodian.id, machineId: shared.broker.id,
      flowKind: 'machine_rpc', routeKind: 'loopback_direct', endpointFingerprint: target.endpoint.endpointId },
    irohMachineAdmission: { localEndpointId: target.endpoint.endpointId, role: 'acceptor', allowedFlows: [],
      resolveApplicationTarget: async () => null,
      resolveProviderBrokerApplicationTarget: broker.resolveProviderBrokerApplicationTarget } });
  onTestFinished(admission.stop);
  await target.startAttemptAcceptor({ admissionPort: Number(new URL(admission.url).port) });

  const listOptions = async (actorAccountId: string) => {
    const catalog = await inTx(tx => readTeamCredentialDiscoveryInTx(tx, {
      actorAccountId, authentication: shared.input.authentication,
      teamIds: personalShare ? [] : [shared.team.id], includeAccountShares: true,
    }));
    if (!catalog.ok) throw new Error('Credential discovery failed');
    return projectConnectedAccountActionFormOptions({ inventory: [], serviceRefs: [shared.sourceAccount.service],
      selectOption: option => option,
      teamResources: catalog.page.resources.map(resource => ({ ...resource,
        displayName: resource.displayName?.content?.t === 'plain' ? resource.displayName.content.v : null,
      })) });
  };
  const revokeAudience = () => inTx(tx => setTeamCredentialAudienceInTx(tx, {
    actorAccountId: shared.custodian.id, authentication: shared.input.authentication,
    input: { resourceId: shared.resource.id, expectedRevision: shared.resource.revision, allMembersAllowedRoutes: null,
      groupGrants: [], memberGrants: [], accountGrants: [] },
  }));
  const createRailwayExecutor = (credentials: Parameters<typeof createCliActionExecutorFromCredentials>[0]['credentials']) => {
    const invokeContributedAction = createDaemonExternalActionContributedInvoker({
      acquireRuntimeRegistryLease: () => recipient.controller.acquireRuntimeRegistry({ resolveRuntimeRegistry: async () => recipient.registry }),
    });
    return createCliActionExecutorFromCredentials({
      credentials,
      accountPluginActions: true, pluginActionExecutionOwner: 'current_process',
      machineId: shared.machine.id, serverId: homeId, serverIdentityId: homeId, serverApiUrl: serverUrl,
      externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: keys.secretKey,
      executeTeamCredentialBrokerAction: brokerExecute,
      invokeContributedAction: request => invokeContributedAction(request),
    });
  };
  const receivedActionIds: string[] = [];
  if (railwayRole) {
    const installedCredentials = { ...recipientCredentials, credentialProvenance: 'stored_session' } as const;
    const executor = createRailwayExecutor(installedCredentials);
    const machineId = shared.machine.id;
    const resolveAuthenticatedAccountId = async (signal?: AbortSignal) =>
      (await fetchAccountProfile({ token: installedCredentials.token, projection: 'self', signal })).id;
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId,
      ...(machineEncryption ? { encryptionMode: 'e2ee', ...machineEncryption } : { encryptionMode: 'plain' }),
      authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
        machineId, resolveInstallationId: () => installationId, resolveCustodianAccountId: resolveAuthenticatedAccountId,
        resolveHomeServerIdentityId: async () => homeId,
        verifyMachineAdmission: args => readMachineRpcAdmissionCurrent({ ...args, privateKey: keys.secretKey,
          daemonToken: installedCredentials.token, serverHttpBaseUrl: serverUrl }),
      }, source),
    });
    registerExternalActionRpcHandler(rpc, {
      machineId, currentServerId: homeId, currentServerHttpBaseUrl: serverUrl,
      resolveAccountId: resolveAuthenticatedAccountId, resolveInstallationId: () => installationId,
      receivingCustody: createInstalledAccountActionCustody(installedCredentials, shared.recipient.id),
      resolveEncryption: async () => {
        const own = projectInstalledAccountEncryption(installedCredentials);
        return own && { ...own, serverIdentityId: homeId, resolveAuthenticatedOwnAccountId: resolveAuthenticatedAccountId };
      },
      isFinalShutdown: () => !requesterSocket.connected, externalActionMachineRequestPrivateKey: keys.secretKey,
      verifyExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({
        ...args, privateKey: keys.secretKey, installationId, serverHttpBaseUrl: serverUrl,
      }),
      prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({
        ...request, purpose: request.purpose ?? { kind: 'external_action' },
        machineId, serverId: homeId, serverHttpBaseUrl: serverUrl, ownCredentials: installedCredentials,
        resolveCurrentMachineExecutionOriginContext: async () => requesterSocket.connected ? { machineId, serverIdentityId: homeId } : null,
        resolveAuthenticatedOwnAccountId: resolveAuthenticatedAccountId,
        createExecutor: admitted => createRailwayExecutor(admitted.credentials),
      }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: installedCredentials, serverApiUrl: serverUrl }),
      executor,
    });
    const method = `${shared.machine.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
    requesterSocket.on(SOCKET_RPC_EVENTS.REQUEST, async (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
      if (packet.method !== method) return;
      const observed = ExternalActionDaemonDispatchRequestSchema.safeParse(packet.params);
      if (observed.success) receivedActionIds.push(observed.data.actionId);
      await runWithServerHttpBaseUrl(serverUrl, () => rpc.handleRequest(packet, acknowledge, 'authenticated_home_socket'));
    });
    const registered = once(requesterSocket, SOCKET_RPC_EVENTS.REGISTERED);
    requesterSocket.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
    await registered;
  }
  return { app, serverUrl, homeId, shared, recipientCredentials, installationId, keys, manifest, recipient, custodian,
    brokerProvider, railwayProvider, cleanupDiagnostics, openTunnel, listOptions, revokeAudience, receivedActionIds,
    setWorkspaceAvailable(available: boolean) { railwayProvider.workspaceAvailable = available; },
    get directMaterialReads() { return directMaterialReads; },
    get homeRefusals() { return homeRefusals; },
    get homeOpenAttempts() { return homeOpenAttempts; },
    get homeAdmissionAttempts() { return homeAdmissionAttempts; },
    get opened() { return opened; },
    get activeOpen() { return activeOpen; },
    get opening() { return opening; },
  };
}
