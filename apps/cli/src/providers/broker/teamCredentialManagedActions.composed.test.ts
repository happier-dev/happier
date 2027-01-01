import { installationXWingPublicKeyFixture, machineMetadataKeysFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { plainShare, plainShareAdmission } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import nacl from 'tweetnacl';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { Server } from 'socket.io';
import { beforeEach, beforeAll, describe, expect, it, onTestFinished, vi, type TestContext } from 'vitest';
import { decodeBase64, encodeBase64, ExternalActionExecutionAuthorizationV1Schema, sealEncryptedDataKeyEnvelopeV1,
  type ActionExecutorContext } from '@happier-dev/protocol';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { computePluginManifestDigestV2 } from '@happier-dev/protocol/plugins/manifest/digest';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readActionFailureCauseV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createExternalActionDaemonDispatchResponse, ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { PROVIDER_BROKER_ACTION_ROUTE_AUDIENCE_V3, PROVIDER_BROKER_OPEN_HTTP_PATH_V1, ProviderBrokerActionOpenResponseV3Schema,
  ProviderBrokerActionRouteGrantPayloadV3Schema, SignedProviderBrokerActionRouteGrantV3Schema,
  createProviderBrokerActionRouteGrantSigningInputV3, type ProviderBrokerActionOpenRequestV3 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { ApiClient } from '@/api/api';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { ApiMachineClient } from '@/api/apiMachine';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { createCliPrivateLabelActionOpener } from '@/api/privateLabels';
import { createExternalActionAuthorizedRequestHeaders, dispatchOriginalAccountAction, prepareExternalActionRequesterAccountAuthorizationResult,
  verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { SIGNED_ROOT_ACTION_EXECUTE_PATH } from '@/daemon/externalActions/signedRootActionControl';
import { prepareInstalledRequesterAccountActionContext, prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import type { RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/composition/executableTypes';
import { withTeamCredentialActionRuntime } from './teamCredentialActionRuntime';
import { createManagedMachineControllerClient } from '@/machines/managed/acquire';
import { sshPublicKey } from '@/machines/managed/bootstrapSshPublicKey';
import { createManagedBootstrapSshCredential, readManagedBootstrapCredential } from '@happier-dev/cli-common/machines/managed';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { startNativeMachineIrohFixture } from '@/testkit/machines/nativeMachineIroh.testkit';
import { createProviderBrokerMachineCarrierTunnelOpen } from '@/daemon/peer/iroh/providerBrokerMachineCarrierTunnelOpen';
import { startPeerMediationLoopbackServer } from '@/daemon/peer/mediation/loopback/server';
import { createConnectedServiceCredentialApi } from '@/api/client/connectedServiceCredentialApi';
import { resolveQualifiedConnectedAccountAtomicV4Negotiation, listQualifiedConnectedAccountsV4,
  listQualifiedConnectedAccountGroupsV4, readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { createConnectedAccountActionTeamResourceCatalogReader } from '@/daemon/connectedServices/purposeBindings/actionTeamResourceCatalog';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '@/daemon/connectedServices/qualifiedConnectedAccountDaemonPersistence';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { startDaemonProviderBrokerRuntime } from './daemonProviderBrokerRuntime';
import { createTeamCredentialBrokerSourceOwner } from './teamCredentialBrokerSourceOwner';
import { createTeamCredentialBrokerActionExecutor } from './teamCredentialActionExecution';
import { createTeamCredentialBrokerActionPurposeExecutor } from './teamCredentialActionClient';
import { createManagedNativeInvocation } from '@/machines/managed/reconcile';
import { createDaemonManagedMachineActionAdapter } from '@/daemon/startup/managedMachineActionAdapter';
import { createCurrentMachineExecutionOriginContextResolver } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { reloadConfiguration } from '@/configuration';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { ManagedAdmissionOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { AcquireResultV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { logger } from '@/ui/logger';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountExecutionRuntime } from '@/plugins/runtime/accountExecutionRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { buildUniversalPluginUiArtifacts } from '../../../../../packages/plugin-sdk/src/ui/build/buildUniversalUiArtifacts';
import { sourcePluginUiBuildOptions } from '../../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';
import { PLUGIN_MANIFEST as AGENT37 } from '../../../../../packages/plugins/machine-agent37/src/manifest';
import { PLUGIN_MANIFEST as BOAT } from '../../../../../packages/plugins/machine-boat/src/manifest';
import { PLUGIN_MANIFEST as HETZNER } from '../../../../../packages/plugins/machine-hetzner/src/index';
import { PLUGIN_MANIFEST as DIGITALOCEAN } from '../../../../../packages/plugins/machine-digitalocean/src/manifest';
import { PLUGIN_MANIFEST as DOCKER } from '../../../../../packages/plugins/machine-docker-sandboxes/src/manifest';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { DOCKER_SANDBOXES_PROVISIONER_ID } from '../../../../../packages/plugins/machine-docker-sandboxes/src/machine/provider';

import { createLightSqliteHarness, createAccountTokenForTests } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { db } from '../../../../server/sources/storage/db';
import { createTeamDirectActionMaterialFixture } from '../../../../server/sources/app/teams/credentials/directActionMaterial.testkit';
import { registerTeamRoutes } from '../../../../server/sources/app/teams/registerTeamRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { startTeamCredentialActionSocketPresence } from '../../../../server/sources/testkit/teamCredentialActionSocketPresence.testkit';
import '../../../../ui/sources/dev/vitestSetup';
import { installApprovalCommonModuleMocks } from '../../../../ui/sources/components/approvals/approvalsTestHelpers';
import { captureLazyActionAccountContext } from '../../../../ui/sources/sync/ops/actions/actionAccountContext';
import { executeManagedMachineNativeAction } from '../../../../ui/sources/sync/api/machines/managedMachineOrigination';
import { upsertServerProfile, setServerProfileIdentityForUrl } from '../../../../ui/sources/sync/domains/server/serverProfiles';
import { TokenStorage } from '../../../../ui/sources/auth/storage/tokenStorage';
import { createSignedAccountContentBinding } from '../../../../server/sources/testkit/accountEncryption';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { accountRoutes } from '../../../../server/sources/app/api/routes/account/accountRoutes';
import { changesRoutes } from '../../../../server/sources/app/api/routes/changes/changesRoutes';
import { featuresRoutes } from '../../../../server/sources/app/api/routes/features/featuresRoutes';
import { registerAuthPingRoute } from '../../../../server/sources/app/api/routes/auth/registerAuthPingRoute';
import { createExternalActionDaemonDispatcher } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

installApprovalCommonModuleMocks({
  text: async () => vi.importActual('../../../../ui/sources/text'),
  router: async () => (await import('../../../../ui/sources/dev/testkit/mocks/router')).createExpoRouterMock().module,
});

const provider = vi.hoisted(() => ({ request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  failures: [] as string[] }));
// Only the OS/network adapter is substituted. Home authentication, Account
// selection, native roles, purpose admission, and plugin activation remain real.
// Mocking the transport also covers concurrent HTTP without module-loader races.
vi.mock('@/plugins/runtime/fetch/globalFetchRuntime', () => ({
  createGlobalFetchRuntime: () => ({
    async request(request) {
      if (!['https://api.agent37.com', 'https://boat.dev', 'https://api.hetzner.cloud', 'https://api.digitalocean.com'].includes(new URL(request.url).origin)) {
        provider.failures.push('unexpected_provider_origin');
        throw new Error('Unexpected external HTTP origin in managed sharing fixture');
      }
      const response = await provider.request(request.url, { method: request.method, headers: request.headers,
        ...(request.body === undefined ? {} : { body: Buffer.from(request.body) }) });
      return { status: response.status, finalUrl: request.url, headers: Object.fromEntries(response.headers.entries()),
        body: new Uint8Array(await response.arrayBuffer()) };
    },
  } satisfies import('@/plugins/runtime/fetch/service').PluginHttpRuntimeAdapter),
}));


/** What an Account host selects for one Action; equal hosts run the same declaration in the same realm. */
function readHostSelection(registry: ResolvedExecutablePluginRuntimeRegistry, action: Readonly<{ pluginId: string; localId: string }>) {
  return { realm: registry.executionRealm,
    manifest: registry.contributes.pluginDeclarations?.find(entry => entry.pluginId === action.pluginId)?.manifest,
    declaration: readResolvedActionContribution(registry.contributes, action)?.admittedTarget?.declaration };
}

describe('Hetzner custodian guest host key admission', () => {
  it.each([
    { localId: 'options', key: 'valid', scenario: 'valid key for a non-acquire role' },
    { localId: 'acquire', key: 'malformed', scenario: 'malformed key for acquire' },
  ] as const)('refuses a $scenario before vendor access', async ({ localId, key }) => {
    provider.request.mockClear();
    const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [HETZNER.id] } });
    onTestFinished(runtime.dispose);
    const manifest = runtime.registry.contributes.pluginDeclarations?.find(entry => entry.pluginId === HETZNER.id)?.manifest;
    if (!manifest) throw new Error('Missing loaded Hetzner declaration');

    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const credential = readManagedBootstrapCredential(createManagedBootstrapSshCredential({ bootstrapPrivateKey: privateKey, randomBytes }));
    if (!credential.guestHostPrivateKey || !credential.guestHostPublicKey) throw new Error('Missing fixture host key');

    const action = { pluginId: manifest.id, localId };
    const actionId = formatQualifiedPluginActionId(action);
    const input = { guestHostPublicKey: credential.guestHostPublicKey };
    const now = Date.now();
    const payload = ProviderBrokerActionRouteGrantPayloadV3Schema.parse({
      v: 3, aud: PROVIDER_BROKER_ACTION_ROUTE_AUDIENCE_V3, grantId: 'guest-key-grant',
      issuedAt: now, expiresAt: now + 60_000, teamId: 'team', resourceId: 'resource',
      initiator: { accountId: 'requester', machineId: 'controller', endpointId: 'a'.repeat(64) },
      target: { custodianAccountId: 'custodian', machineId: 'broker', endpointId: 'b'.repeat(64) },
      declaration: { version: manifest.version, manifestDigestSha256: computePluginManifestDigestV2(manifest) },
      inputDigest: computeActionInputApprovalDigestV1(actionId, input),
      consumer: { kind: 'action_operation', actionId, operationId: 'operation', pluginVersion: manifest.version,
        purpose: { consumer: action, purpose: 'cloud-api' } },
      source: { v: 1, kind: 'connected_account', credentialIncarnation: 'credential-row',
        target: { kind: 'account', account: { service: { pluginId: manifest.id, localId: 'hetzner-account' }, accountId: 'cloud' } } },
    });
    const signingKey = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(101)), secretKey: new Uint8Array(32).fill(101) };
    const authority = SignedProviderBrokerActionRouteGrantV3Schema.parse({ payload, signature: {
      alg: 'ml-dsa-65', keyId: 'fixture-home',
      valueBase64Url: Buffer.from(signMlDsa65(Buffer.from(createProviderBrokerActionRouteGrantSigningInputV3(payload)),
        signingKey.secretKey)).toString('base64url'),
    } });
    const unexpected = () => { throw new Error('Guest key refusal must precede credential access'); };
    const purposeBindings = createConnectedAccountPurposeBindingOwner({
      store: { read: unexpected, update: unexpected, subscribe: unexpected },
      selectTarget: unexpected, resolveTarget: unexpected, materializeAccount: unexpected,
    });
    const execute = createTeamCredentialBrokerActionExecutor({ purposeBindings, withRuntime: read => read(runtime.registry) });
    await expect(execute({ authority, source: plainShare(payload.source), input, signal: new AbortController().signal,
      guestHostPrivateKey: key === 'valid' ? credential.guestHostPrivateKey : 'malformed SSH host key',
    })).rejects.toMatchObject({ failure: { ok: false, reasonCode: 'resource_forbidden' } });
    expect(provider.request).not.toHaveBeenCalled();
  });
});

describe('two-Account Team provisioner managed entry point', () => {
  // Home identity is process-wide even when each case opens a fresh database.
  const homeId = 'srv_two_account_managed';

  beforeAll(async () => {
    // Account activation consumes the normal generated executable graphs. Build
    // current source through the SDK owner instead of substituting activation.
    const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
    const directory = await mkdtemp(join(tmpdir(), 'team-cloud-artifact-input-'));
    try {
      const options = await sourcePluginUiBuildOptions({ repoRoot });
      for (const [name, manifest] of [['machine-agent37', AGENT37], ['machine-boat', BOAT], ['machine-hetzner', HETZNER],
        ['machine-digitalocean', DIGITALOCEAN]] as const) {
        const manifestPath = join(directory, manifest.id + '.json');
        await writeFile(manifestPath, JSON.stringify(manifest));
        await buildUniversalPluginUiArtifacts(join(repoRoot, 'packages/plugins', name), manifestPath, options);
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  async function openHome({ signal, onTestFinished }: TestContext, tempDirPrefix: string): Promise<void> {
    signal.throwIfAborted();
    const opening = createLightSqliteHarness({ tempDirPrefix, initAuth: true, initEncrypt: true, env: {
      HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
      HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: '1', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: homeId,
    } });
    // Vitest can time out while SQLite is still opening. Finish this attempt
    // before another case can start using the process-wide database.
    onTestFinished(async () => {
      const harness = await opening.catch(() => undefined);
      await harness?.close();
    });
    await opening;
    signal.throwIfAborted();
  }

  it.for([
    { name: 'shared controller', ownedE2ee: false, broadCatalog: false },
    { name: 'owned E2EE controller from Hetzner Configure', ownedE2ee: true, broadCatalog: false },
    { name: 'broad catalog on owned controller', ownedE2ee: true, broadCatalog: true },
  ])('$name lists only the admitted requester’s Hetzner options', async ({ ownedE2ee, broadCatalog }, test) => {
    const { signal, onTestFinished } = test;
    await openHome(test, 'shared-controller-catalog-');
    const service = HETZNER.contributes.connectedAccountDescriptors[0]!;
    const shared = await createTeamDirectActionMaterialFixture({ manifest: HETZNER, deliveryMode: 'brokered',
      serviceId: service.id, authenticationModeId: service.authentication.defaultModeId, homeServerIdentityId: homeId });
    const broker = shared.broker!;
    const installedHome = ownedE2ee ? await mkdtemp(join(tmpdir(), 'provisioner-catalog-controller-')) : undefined;
    if (installedHome) {
      vi.stubEnv('HAPPIER_HOME_DIR', installedHome);
      reloadConfiguration();
      onTestFinished(async () => {
        vi.unstubAllEnvs();
        reloadConfiguration();
        await rm(installedHome, { recursive: true, force: true });
      });
    }
    const identity = installedHome ? await readOrCreateInstallationIdentity() : undefined;
    const installationId = identity?.installationId ?? crypto.randomUUID();
    const signing = identity ? installationKeyPairFixture(decodeBase64(identity.privateKey, 'base64url').slice(0, 32)) : installationKeyPairFixture();
    const brokerKeys = installationKeyPairFixture();
    const brokerInstallationId = crypto.randomUUID();
    const owner = ownedE2ee ? shared.recipient : shared.custodian;
    const contentKey = ownedE2ee ? nacl.box.keyPair() : undefined;
    const machineKey = nacl.randomBytes(32);
    if (contentKey) await db.account.update({ where: { id: owner.id }, data: {
      encryptionMode: 'e2ee', ...createSignedAccountContentBinding(contentKey.publicKey),
    } });
    await db.machine.update({ where: { id: shared.machine.id }, data: { accountId: owner.id,
      installationId, installationPublicKey: signing.ed25519PublicKey, installationMlDsa65PublicKey: signing.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(signing.publicKey),
      ...(contentKey ? { metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: machineKey,
        encryptionVariant: 'dataKey' }).encodeStored({ host: 'Hetzner controller', platform: 'linux', happyCliVersion: 'test',
          homeDir: '/fixture', happyHomeDir: '/fixture', ...machineMetadataKeysFixture(encodeBase64(signing.publicKey, 'base64url')) }),
        dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey,
          recipientPublicKey: contentKey.publicKey, randomBytes }) } : {}),
      operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
    await db.machine.update({ where: { id: broker.id }, data: { installationId: brokerInstallationId, installationMlDsa65PublicKey: brokerKeys.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(brokerKeys.publicKey) } });
    if (!ownedE2ee) await db.machineGrant.create({ data: { principalKind: 'account', machineId: shared.machine.id,
      accountId: shared.recipient.id, accessLevel: 'admin', createdByAccountId: shared.custodian.id } });
    const session = await db.session.create({ data: { accountId: shared.recipient.id, tag: crypto.randomUUID(),
      encryptionMode: 'plain', metadata: '{}' } });
    const source = await db.machine.create({ data: { accountId: shared.recipient.id, active: true,
      metadata: shared.machine.metadata, dataEncryptionKey: shared.machine.dataEncryptionKey,
      installationId: crypto.randomUUID(), installationMlDsa65PublicKey: brokerKeys.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(brokerKeys.publicKey), id: crypto.randomUUID() } });
    await db.accessKey.create({ data: { accountId: shared.recipient.id, machineId: source.id,
      sessionId: session.id, data: 'fixture-session-source' } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    onTestFinished(() => app.close());
    const inventoryReads: Array<{ accountId: string; signed: boolean }> = [];
    const signedTeamReads: Array<{ accountId: string; path: string; status: number }> = [];
    app.addHook('onResponse', async (request, reply) => {
      const path = request.routeOptions.url;
      if (request.externalActionExecutionAuthorized === true
        && (path === '/v1/teams/list' || path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)) {
        signedTeamReads.push({ accountId: request.userId, path, status: reply.statusCode });
      }
      if (request.method === 'GET' && request.routeOptions.url === '/v4/connect/qualified/accounts') {
        inventoryReads.push({ accountId: request.userId, signed: request.externalActionExecutionAuthorized === true });
      }
    });
    registerTeamRoutes(app);
    registerQualifiedConnectedAccountCredentialRoutesV4(app);
    let receiveAction: Parameters<typeof createExternalActionDaemonDispatcher>[0]['forwardRpc'];
    registerExternalActionRoutes(app, ownedE2ee ? { dispatch: createExternalActionDaemonDispatcher({ io: new Server(),
      forwardRpc: request => receiveAction(request) }) } : undefined);
    if (ownedE2ee) {
      machinesRoutes(app);
      accountRoutes(app);
      changesRoutes(app);
      featuresRoutes(app);
      registerAuthPingRoute(app);
    }
    const presence = startTeamCredentialActionSocketPresence(app);
    app.resolveCurrentSessionMachine = async request => request.accountId === shared.recipient.id && request.sessionId === session.id ? source.id : null;
    onTestFinished(() => presence.close());
    const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const accountToken = (accountId: string) => createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
    const credentials = { token: await accountToken(owner.id), encryption: contentKey
      ? { type: 'dataKey', machineKey: contentKey.secretKey, publicKey: contentKey.publicKey } : null } as const;
    const requesterToken = await accountToken(shared.recipient.id);
    await presence.connect({ baseUrl: serverUrl, accountId: shared.custodian.id,
      machineId: broker.id, installationId: brokerInstallationId, keys: brokerKeys });
    if (ownedE2ee) await presence.connect({ baseUrl: serverUrl, accountId: owner.id,
      machineId: shared.machine.id, installationId, keys: signing });
    const openingRuntime = createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: broadCatalog ? [HETZNER.id, DOCKER.id] : [HETZNER.id],
      scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() } } });
    onTestFinished(async () => {
      const runtime = await openingRuntime.catch(() => undefined);
      await runtime?.dispose();
    });
    const native = await openingRuntime;
    signal.throwIfAborted();
    const api = createConnectedServiceCredentialApi(credentials);
    const getAccountEncryptionMode = () => api.getAccountEncryptionMode();
    const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials, getAccountEncryptionMode,
      secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(credentials) }) });
    const purposes = createDaemonConnectedAccountPurposeBindingRuntime({
      reloadController: native.controller,
      establishedRuntimeOwner: createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials, reloadController: native.controller,
        getAccountEncryptionMode, configuration: persistence.configuration }),
      resolveQualifiedConnectedAccountV4Support: () => resolveQualifiedConnectedAccountAtomicV4Negotiation(undefined),
      qualifiedApi: {
        listAccounts: (service, signal) => listQualifiedConnectedAccountsV4({ token: credentials.token, service, signal }),
        listAccountsForServices: (services, signal) => listQualifiedConnectedAccountsV4({ token: credentials.token, services, signal }),
        listGroups: (service, signal) => listQualifiedConnectedAccountGroupsV4({ token: credentials.token, service, signal }),
        readGroup: (group, signal) => readQualifiedConnectedAccountGroupV4({ token: credentials.token, group, signal }),
      },
      listTeamResources: createConnectedAccountActionTeamResourceCatalogReader({
        homeDomainAction: createAccountServerActionDeps({ token: credentials.token, serverId: 'catalog-home',
          serverHttpBaseUrl: serverUrl }).homeDomainAction!,
        privateLabelOpen: createCliPrivateLabelActionOpener(credentials),
      }),
    });
    const controller = { machineId: shared.machine.id, installationId };
    const contribution = { pluginId: HETZNER.id, localId: HETZNER.contributes.machineProvisioners[0]!.id };
    const input = { homeId, controller, contribution };
    const actionId = 'machines.provisioners.list';
    const target = { kind: 'machine' as const, machineId: controller.machineId };
    const homeTarget = resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId,
      canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }, authority: 'current_connection' });
    const { createManagedMachineAcquisitionDriver } = await import('@/machines/managed/acquire');
    const authority = createManagedProviderOperationAuthority({ materializationBaseDir: native.happyHomeDir,
      purposeBindingOwner: purposes, createActionFormConnectedAccountOptionsReader: purposes.createActionFormConnectedAccountOptionsReader,
      requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(),
      resolveRequestAuthHttpPort: () => { throw new Error('Catalog cannot open credential material'); },
      createRedactionLease: () => createProviderRedactionLease({ values: [] }) });
    const driver = createManagedMachineAcquisitionDriver({ credentials, token: credentials.token, serverUrl,
      homeId, homeTarget, controller, runtimeRegistry: native.registry, externalActionMachineRequestPrivateKey: signing.secretKey,
      managedProviderOperationAuthority: authority });
    const list = async (context: ActionExecutorContext) => {
      const { ManagedMachineActionOutputSchemasV1 } = await import('@happier-dev/protocol/machines/managed/actionsV1');
      const result = await runWithServerHttpBaseUrl(serverUrl, () => driver.execute(actionId, input, {
        requestId: context.actionRequestId!, context, signal,
      }));
      return ManagedMachineActionOutputSchemasV1[actionId].parse(result).provisioners[0]?.credentialPurposes?.[0]?.options;
    };
    const admit = async (sessionCaller = false): Promise<ActionExecutorContext> => {
      const requestId = crypto.randomUUID();
      const origin = sessionCaller ? SessionActionRpcOriginV1Schema.parse({ v: 1, requestId,
        caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'catalog-turn', callerPermissionMode: 'default' }) : undefined;
      const prepared = await prepareExternalActionRequesterAccountAuthorizationResult({ actionId, input, requestId, target,
        machineId: controller.machineId, accountId: shared.recipient.id, accountEncryptionMode: 'plain',
        tokenEpochHint: shared.recipient.tokenEpoch, token: requesterToken, serverId: 'catalog-home', serverIdentityId: homeId,
        serverHttpBaseUrl: serverUrl, signal, installationId: origin ? source.installationId! : installationId,
        privateKey: origin ? brokerKeys.secretKey : signing.secretKey,
        ...(origin ? { sourceMachineId: source.id, sessionActionOrigin: origin } : {}) });
      if (!('authorization' in prepared)) throw new Error(JSON.stringify(prepared));
      expect(prepared.authorization.binding.accountId).toBe(shared.recipient.id);
      return { surface: sessionCaller ? 'agent' : 'ui', authority: sessionCaller ? 'account_automation' : 'present_user',
        actionCaller: origin?.caller, actionRequestId: requestId, runtimeAccountId: shared.recipient.id,
        externalActionExecutionAuthorization: prepared.authorization, externalActionTarget: target, serverIdentityId: homeId };
    };
    const sharedOption = { value: { teamId: shared.team.id,
      selection: { source: 'team_resource', resourceId: shared.resource.id, deliveryMode: 'brokered' } }, label: 'Shared cloud' };
    if (contentKey) {
      vi.stubEnv('HAPPIER_SERVER_URL', serverUrl);
      reloadConfiguration();
      await adoptServerProfileHomeConnectionDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId,
        canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] },
        observation: 'exact', createIfMissing: true, use: true });
      reloadConfiguration();
      const profile = await upsertServerProfile({ serverUrl });
      await setServerProfileIdentityForUrl(serverUrl, homeId);
      const deviceCredential = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
        token: requesterToken, encryption: { machineKey: encodeBase64(contentKey.secretKey), publicKey: encodeBase64(contentKey.publicKey) },
      });
      onTestFinished(() => deviceCredential.mockRestore());
      const resolveOrigin = createCurrentMachineExecutionOriginContextResolver({ serverUrl,
        resolveCurrentMachineId: () => controller.machineId, resolveCurrentServerIdentityId: () => homeId });
      const makeExecutor = (requester?: RequesterAccountActionContext) => {
        const actionCredentials = requester?.credentials ?? credentials;
        return createCliActionExecutorFromCredentials({ credentials: actionCredentials, machineId: controller.machineId, serverId: profile.id,
          serverApiUrl: serverUrl, serverIdentityId: homeId, pluginActionExecutionOwner: 'current_process',
          managedMachineAction: createDaemonManagedMachineActionAdapter({ credentials: actionCredentials, controllerCredentials: credentials,
            machineId: controller.machineId, serverBaseUrl: serverUrl, serverId: profile.id,
            installationIdentity: { installationId, privateKey: signing.secretKey }, managedProviderOperationAuthority: authority,
            resolveCurrentMachineExecutionOriginContext: resolveOrigin, acquireRuntimeRegistryLease: () => native.controller.acquireRuntimeRegistry() }),
          actionsSettingsProvider: createActionSettingsProvider() });
      };
      const executor = makeExecutor();
      const resolveTarget = createDaemonExternalActionTargetResolver({ credentials });
      receiveAction = async request => {
        const dispatch = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
        const execution = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: dispatch.actionId, envelope: dispatch.envelope,
          principal: dispatch.principal, executionAuthorization: dispatch.executionAuthorization,
          currentMachineId: controller.machineId, currentInstallationId: installationId,
          currentServerId: profile.id, currentServerHttpBaseUrl: serverUrl, currentAccountId: owner.id,
          ...(request.machineAdmission ? { machineAdmission: request.machineAdmission } : {}),
          externalActionMachineRequestPrivateKey: signing.secretKey, executor, resolveTarget, signal,
          verifyExecutionAuthorization: verification => verifyExternalActionExecutionAuthorizationCurrent({
            ...verification, installationId, privateKey: signing.secretKey, serverHttpBaseUrl: serverUrl,
          }),
          prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ authorization: request.authorization,
            purpose: request.purpose ?? { kind: 'external_action' }, machineId: controller.machineId, serverId: profile.id,
            serverHttpBaseUrl: serverUrl, ownCredentials: credentials, resolveCurrentMachineExecutionOriginContext: resolveOrigin,
            signal: request.signal, createExecutor: makeExecutor }),
        });
        return { ok: true, result: execution.kind === 'response' ? createExternalActionDaemonDispatchResponse(execution.prepared) : execution };
      };
      const account = await captureLazyActionAccountContext(profile.id, signal);
      onTestFinished(() => account.dispose());
      if (broadCatalog) {
        const result = await executeManagedMachineNativeAction({ account, actionId, input: { homeId, controller }, signal,
          context: { surface: 'ui', authority: 'present_user', actionRequestId: crypto.randomUUID() } });
        expect(result).toMatchObject({ ok: true, result: {
          provisioners: expect.arrayContaining([
            expect.objectContaining({ contribution, credentialPurposes: [expect.objectContaining({ options: [sharedOption] })] }),
            expect.objectContaining({ contribution: { pluginId: DOCKER.id, localId: DOCKER_SANDBOXES_PROVISIONER_ID } }),
          ]),
        } });
        return;
      }
      const result = await executeManagedMachineNativeAction({ account, actionId, input, signal,
        context: { surface: 'ui', authority: 'present_user', actionRequestId: crypto.randomUUID() } });
      expect(result).toMatchObject({ ok: true, result: { provisioners: [{ contribution, credentialPurposes: [
        { options: [sharedOption] },
      ] }] } });
      expect(inventoryReads).toEqual([{ accountId: owner.id, signed: true }]);
      expect(signedTeamReads).toEqual([
        { accountId: owner.id, path: '/v1/teams/list', status: 200 },
        { accountId: owner.id, path: TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, status: 200 },
      ]);
      return;
    }
    expect(await list({ surface: 'ui', actionRequestId: crypto.randomUUID() })).toEqual([
      expect.objectContaining({ value: shared.sourceAccount }),
    ]);
    const requester = await admit();
    const agent = await admit(true);
    expect(await list(requester)).toEqual([sharedOption]);
    expect(await list(agent)).toEqual([sharedOption]);
    expect(inventoryReads).toEqual([
      { accountId: shared.custodian.id, signed: false },
      { accountId: shared.recipient.id, signed: true },
      { accountId: shared.recipient.id, signed: true },
    ]);
    await expect(list({ surface: 'ui', actionRequestId: crypto.randomUUID(), machineAdmission: {
      actorAccountId: shared.custodian.id, custodianAccountId: shared.recipient.id, machineId: controller.machineId,
      installationId, role: 'manage', encryptionMode: 'plain',
    } })).rejects.toMatchObject({ code: 'credential_unavailable' });
    await db.teamMembership.update({ where: { id: shared.membership.id }, data: { status: 'suspended' } });
    const accessRemoved = { code: 'session_team_credential_binding_rejected', reason: 'access_removed' };
    await expect(list(await admit())).rejects.toMatchObject(accessRemoved);
    await expect(list(await admit(true))).rejects.toMatchObject(accessRemoved);
    await db.machine.update({ where: { id: controller.machineId }, data: { installationId: crypto.randomUUID() } });
    await expect(list(requester)).rejects.toMatchObject({
      code: 'action_forbidden', response: { status: 401 }, failureCause: { phase: 'home.authorization.machine_identity', httpStatus: 401 },
    });
    expect(inventoryReads.filter(read => read.accountId === shared.custodian.id)).toHaveLength(1);
  }, 180_000);
  const managedCases = [
    ...[AGENT37, BOAT].flatMap(manifest => [
      ...(['options', 'acquire'] as const).map(role => ({ manifest, role, brokerRealm: false })),
      { manifest, role: 'options' as const, brokerRealm: true },
    ]),
    { manifest: BOAT, role: 'check' as const, brokerRealm: true },
    { manifest: HETZNER, role: 'options' as const, brokerRealm: true },
    ...[HETZNER, DIGITALOCEAN].map(manifest => ({ manifest, role: 'acquire' as const, brokerRealm: true })),
  ];
  it.for([
    ...managedCases.map(item => ({ ...item, mismatchedGuestPin: false })),
    { manifest: HETZNER, role: 'acquire' as const, brokerRealm: true, mismatchedGuestPin: true },
  ])(
    'runs $manifest.id $role brokerRealm=$brokerRealm mismatchedGuestPin=$mismatchedGuestPin with a signed native root', async ({ manifest, role, brokerRealm, mismatchedGuestPin }, test) => {
    const { signal, onTestFinished } = test;
    const server = '../../../../server/sources/';
    const { registerTeamCredentialResourceRoutes }: typeof import('../../../../server/sources/app/teams/credentials/registerTeamCredentialResourceRoutes') = await import(server + 'app/teams/credentials/registerTeamCredentialResourceRoutes');
    const { resolvePeerMediationGrantSigningConfig }: typeof import('../../../../server/sources/app/machines/peer/mediation/mintDirectRouteGrantV1') = await import(server + 'app/machines/peer/mediation/mintDirectRouteGrantV1');
    const { createExternalActionDaemonDispatcher }: typeof import('../../../../server/sources/app/api/socket/externalActionDispatcher') = await import(server + 'app/api/socket/externalActionDispatcher');
    const { machinesRoutes }: typeof import('../../../../server/sources/app/api/routes/machines/machinesRoutes') = await import(server + 'app/api/routes/machines/machinesRoutes');
    const { registerPluginAvailabilityRoutes }: typeof import('../../../../server/sources/app/plugins/availability/routes') = await import(server + 'app/plugins/availability/routes');
    const { accountRoutes }: typeof import('../../../../server/sources/app/api/routes/account/accountRoutes') = await import(server + 'app/api/routes/account/accountRoutes');
    const { featuresRoutes }: typeof import('../../../../server/sources/app/api/routes/features/featuresRoutes') = await import(server + 'app/api/routes/features/featuresRoutes');
    const { changesRoutes }: typeof import('../../../../server/sources/app/api/routes/changes/changesRoutes') = await import(server + 'app/api/routes/changes/changesRoutes');
    const { registerManagedMachineRoutes }: typeof import('../../../../server/sources/app/machines/managed/managedRoutes') = await import(server + 'app/machines/managed/managedRoutes');
    const { createReleaseLessDeclarationV1 }: typeof import('../../../../server/sources/app/plugins/availability/currentDeclaration') = await import(server + 'app/plugins/availability/currentDeclaration');
    await openHome(test, 'two-account-managed-');
    const bundled = loadCurrentBundledPluginLocatorResult({ pluginIds: [manifest.id] }).loadedPlugins[0];
    if (!bundled) throw new Error(`Missing admitted declaration for ${manifest.id}`);
    const descriptor = manifest.contributes.connectedAccountDescriptors[0]!;
    // Home and the broker must bind the same shipped declaration bytes.
    const shared = await createTeamDirectActionMaterialFixture({ manifest: bundled.manifest, serviceId: descriptor.id,
      authenticationModeId: descriptor.authentication.defaultModeId, homeServerIdentityId: homeId,
      deliveryMode: brokerRealm ? 'brokered' : 'direct' });
    const signing = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    const sharedController = role === 'check' && brokerRealm;
    const controllerOwner = sharedController ? shared.custodian : shared.recipient;
    const declaration = createReleaseLessDeclarationV1(bundled.manifest);
    if (sharedController) {
      await db.machineGrant.create({ data: { principalKind: 'account', machineId: shared.machine.id,
        accountId: shared.recipient.id, accessLevel: 'admin', createdByAccountId: controllerOwner.id } });
      await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: shared.recipient.id, pluginId: manifest.id } },
        data: { accountId: controllerOwner.id, releaseLessDeclaration: { schemaVersion: 2, legacyDeclaration: null,
          machines: [{ machineId: shared.machine.id, machineInstallationId: installationId, declaration }] } } });
    }
    await db.machine.update({ where: { id: shared.machine.id }, data: { accountId: controllerOwner.id, installationId,
      installationPublicKey: signing.ed25519PublicKey, installationMlDsa65PublicKey: signing.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(signing.publicKey), operationProtocolCapabilitiesRevision: 1, pluginMaterializationRevision: BigInt(1),
      operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
    await db.pluginMachineMaterialization.create({ data: { accountId: controllerOwner.id, serverIdentityId: homeId,
      machineId: shared.machine.id, materializationId: installationId, pluginId: manifest.id, version: manifest.version,
      sourceClass: 'bundledFirstParty', portableRelease: false,
      archiveDigestSha256: declaration.manifestDigestSha256,
      uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    onTestFinished(() => app.close());
    let receiveAction: Parameters<typeof createExternalActionDaemonDispatcher>[0]['forwardRpc'];
    const signedControlOptions = (manifest.id === BOAT.id || manifest.id === HETZNER.id) && role === 'options' && brokerRealm;
    if (signedControlOptions) {
      machinesRoutes(app);
      const { registerSessionListingRoutes }: typeof import('../../../../server/sources/app/api/routes/session/registerSessionListingRoutes') = await import(server + 'app/api/routes/session/registerSessionListingRoutes');
      registerSessionListingRoutes(app);
      registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io: new Server(),
        forwardRpc: request => {
          if (!receiveAction) throw new Error('Requester Machine receiver not installed');
          return receiveAction(request);
        } }) });
    } else registerExternalActionRoutes(app);
    if (manifest.id === HETZNER.id) registerTeamRoutes(app);
    else registerTeamCredentialResourceRoutes(app);
    registerQualifiedConnectedAccountCredentialRoutesV4(app);
    registerPluginAvailabilityRoutes(app);
    accountRoutes(app);
    featuresRoutes(app);
    changesRoutes(app);
    if (!signedControlOptions) registerManagedMachineRoutes(app);
    const sessionBoundPath = '/test/session-bound-action';
    if (role === 'check' && brokerRealm) {
      app.post(sessionBoundPath, {
        preHandler: app.authenticate,
        config: { restrictedCredentialBinding: { scope: 'session', session: 'body.consumer.sessionId' } },
      }, async () => ({ ok: true }));
    }
    const presence = startTeamCredentialActionSocketPresence(app);
    onTestFinished(() => presence.close());
    const materialRequests: unknown[] = [];
    app.addHook('preHandler', async request => { if (request.url.endsWith('/direct-material')) materialRequests.push(request.body); });
    const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const credentials = { token: await createAccountTokenForTests(shared.recipient.id, { kind: 'account', authority: 'present_user' }), encryption: null } as const;
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'two-account-managed-runtime-'));
    onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
    vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
    vi.stubEnv('HAPPIER_SERVER_URL', serverUrl);
    reloadConfiguration();
    onTestFinished(() => { vi.unstubAllEnvs(); reloadConfiguration(); });
    const homeDescriptor = { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl,
      revision: 1, endpoints: [{ kind: 'https' as const, url: serverUrl }] };
    await adoptServerProfileHomeConnectionDescriptor({ descriptor: homeDescriptor, observation: 'exact', createIfMissing: true, use: true });
    reloadConfiguration();
    const controller = { machineId: shared.machine.id, installationId };
    const contribution = { pluginId: manifest.id, localId: manifest.contributes.machineProvisioners[0]!.id };
    const input = { homeId, controller, contribution, selectors: {}, credentials: [{ purpose: { consumer: contribution, purpose: 'cloud-api' },
      teamId: shared.team.id, selection: { source: 'team_resource' as const, resourceId: shared.resource.id,
        ...(brokerRealm ? { deliveryMode: 'brokered' as const }
          : { deliveryMode: 'direct' as const, disclosedMember: shared.sourceAccount }) } }] };
    const cloudSsh = manifest.id === HETZNER.id || manifest.id === DIGITALOCEAN.id;
    const choices = manifest.id === HETZNER.id ? { serverTypeId: 'cpx22', imageId: 'ubuntu-24.04', locationId: 'fsn1',
      publicNetworking: { ipv4: true, ipv6: false } }
      : manifest.id === DIGITALOCEAN.id ? { regionSlug: 'nyc3', sizeSlug: 's-1vcpu-1gb', imageId: 'ubuntu-24-04-x64',
        publicNetworking: { ipv6: false } }
      : manifest.id === AGENT37.id ? { kind: 'vm', size: '2-4', region: 'eu' }
        : { size: 'small', source: { kind: 'blank' } };
    const expectedOptions = manifest.id === HETZNER.id ? { dimensions: {
      network: expect.arrayContaining([expect.objectContaining({ id: '10' }), expect.objectContaining({ id: '11' })]),
    } } : { dimensions: { size: expect.arrayContaining([expect.objectContaining({ id: choices.size })]) } };
    const acquireInput = { enrollmentIdentity: cloudSsh ? { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
      role: 'server', adminAccessAtCreation: 'preauthorized' } : { kind: 'guestProcess', role: 'sandbox' }, selection: {
      kind: 'one-off', homeId, controller, launch: { provider: contribution, schemaVersion: 1, name: 'Shared compute', choices,
        credentials: input.credentials }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } };
    const rootActionId = role === 'acquire' ? 'machines.managed.acquire' : `machines.provisioners.${role}` as const;
    const requestId = crypto.randomUUID();
    const issued = await app.inject({ method: 'POST', url: `/v1/actions/${rootActionId}/execution-authorization`,
      headers: { authorization: `Bearer ${credentials.token}` }, payload: { v: 1, machineId: shared.machine.id,
        envelope: { v: 1, requestId, target: { kind: 'machine', machineId: shared.machine.id }, input: role === 'acquire' ? acquireInput : input } } });
    expect(issued.statusCode, issued.body).toBe(200);
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
    // This projection is the Machine signing/network boundary. The managed
    // driver supplies the real native effect and any reviewed child itself.
    Object.defineProperty(authorization, 'requesterHttpProjection', { value: {
      accountId: shared.recipient.id, serverId: 'two-account-home', serverIdentityId: homeId, serverHttpBaseUrl: serverUrl,
      accountEncryptionMode: 'plain', isCurrent: async () => true,
      createRequestHeaders: async (request: Parameters<NonNullable<typeof authorization.requesterHttpProjection>['createRequestHeaders']>[0]) =>
        createExternalActionAuthorizedRequestHeaders({ authorization, target: authorization.binding.target,
          installationId, privateKey: signing.secretKey, ...request }),
    } satisfies NonNullable<typeof authorization.requesterHttpProjection> });
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', runtimeAccountId: shared.recipient.id,
      externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target,
      actionRequestId: requestId, serverId: 'two-account-home', serverIdentityId: homeId,
      operationAcceptance: { operationId: requestId, accept() {} }, operationOwnerUpdate: { update() {} } };

    provider.request.mockReset();
    provider.failures.length = 0;
    let sshCredential: ReturnType<typeof readManagedBootstrapCredential> | undefined;
    // Observe the real logging boundary without replacing its implementation.
    // Only the owner's closed diagnostic payload is included in test failures.
    const diagnosticLog = vi.spyOn(logger, 'warnLocalFile');
    onTestFinished(() => diagnosticLog.mockRestore());
    provider.request.mockImplementation(async (url, init) => {
      const { origin, pathname: path } = new URL(url);
      const method = init?.method ?? 'GET';
      const creatingCloudGuest = cloudSsh && method === 'POST' && (path === '/v1/servers' || path === '/v2/droplets');
      const meta = { pagination: { next_page: null } };
      const hetznerCatalogPaths = {
        '/v1/server_types': { server_types: [], meta }, '/v1/images': { images: [], meta }, '/v1/locations': { locations: [], meta },
        '/v1/pricing': { pricing: { currency: 'EUR' } },
      };
      const hetznerResponse = Object.entries(hetznerCatalogPaths).find(([catalogPath]) => catalogPath === path)?.[1];
      const hetznerRecovery = role === 'acquire' && brokerRealm && origin === 'https://api.hetzner.cloud' && method === 'GET'
        && (path === '/v1/servers' || path === '/v1/primary_ips');
      const supported = creatingCloudGuest || hetznerRecovery || (origin === 'https://api.hetzner.cloud' ? method === 'GET' && hetznerResponse !== undefined
        : origin === 'https://api.agent37.com'
        ? path === '/v1/instances' && (method === 'GET' || method === 'POST')
        : method === 'GET' && ['/api/v1/limits', '/api/v1/saved-snapshots', '/api/v1/sandboxes'].includes(path)
          || method === 'POST' && path === '/api/v1/sandboxes');
      if (!supported) {
        provider.failures.push(`unexpected_request:${method}:${path}`);
        throw new Error('Unexpected provider request in managed sharing fixture');
      }
      if (new Headers(init?.headers).get('authorization') !== 'Bearer shared-token') {
        provider.failures.push(`authorization_mismatch:${method}:${path}`);
        throw new Error('Provider request did not receive the selected credential');
      }
      if (creatingCloudGuest) {
        const { user_data: userData } = await new Response(init?.body).json();
        const cloudInit = JSON.parse(userData.slice('#cloud-config\n'.length));
        if (!sshCredential) throw new Error('Missing fixture SSH credential');
        expect(cloudInit.ssh_keys.ed25519_private === sshCredential.guestHostPrivateKey).toBe(true);
        expect(cloudInit.ssh_keys.ed25519_public).toBe(sshCredential.guestHostPublicKey);
        expect(cloudInit.users[0].ssh_authorized_keys).toEqual([sshPublicKey(sshCredential.bootstrapPrivateKey)]);
        return Response.json(origin === 'https://api.hetzner.cloud' ? { server: { id: 42 } } : { droplet: { id: 42 } }, { status: 201 });
      }
      if (hetznerRecovery) return Response.json(path === '/v1/servers' ? { servers: [], meta } : { primary_ips: [], meta });
      if (origin === 'https://api.hetzner.cloud') return Response.json(hetznerResponse);
      const creating = init?.method === 'POST';
      return Response.json(manifest.id === AGENT37.id ? creating ? { id: 'ab12cd34ef', status: 'running' } : { data: [] }
        : new URL(url).pathname.endsWith('/limits') ? { ok: true, type: 'limits.info', sandboxPlanKey: 'box_100', sandboxPlanDollars: 100,
          canStart: true, activeSandboxes: 0, maxActiveSandboxes: 100, billingStatus: 'active' }
        : creating ? { ok: true, type: 'sandbox.created', status: 'provisioning', ttlSeconds: null,
          sandbox: { id: 'bx_23456789', state: 'provisioning' } }
        : new URL(url).pathname.endsWith('/sandboxes') ? { ok: true, type: 'sandbox.list', sandboxes: [] }
        : { ok: true, type: 'snapshot.saved.list', snapshots: [] },
        { status: creating ? manifest.id === AGENT37.id ? 201 : 202 : 200 });
    });
    await runWithServerHttpBaseUrl(serverUrl, async () => {
      await ensureCliActionPolicySettings(credentials, serverUrl);
      const snapshot = getActiveAccountSettingsSnapshot();
      expect(snapshot?.source).toBe('network');
      if (!snapshot) throw new Error('Real Home settings unavailable');
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
        serverHttpBaseUrl: serverUrl, isCurrent: async () => true });
      const native = await createAdmittedPluginRuntimeFixture({ happyHomeDir, runtimeOptions: { pluginIds: [manifest.id],
        scopedActionRuntime: { credentials, savedSecretOperationContext, actionsSettingsProvider: createActionSettingsProvider() } } });
      onTestFinished(native.dispose);
      let accountCompositions = 0;
      let brokerAdmissions = 0;
      let firstBrokerOpen: ProviderBrokerActionOpenRequestV3 | undefined;
      let latestBrokerOpen: ProviderBrokerActionOpenRequestV3 | undefined;
      let brokerExecute: Parameters<typeof resolveAccountExecutionRuntime>[0]['executeTeamCredentialBrokerAction'];
      let brokerHost: ReturnType<typeof readHostSelection> | undefined;
      let publishBrokerIngress: (() => Promise<void>) | undefined;
      if (brokerRealm) {
        if (!shared.broker) throw new Error('Missing custodian Machine');
        const brokerMachine = shared.broker;
        const source = await startNativeMachineIrohFixture(join(happyHomeDir, 'requester-iroh'));
        const target = await startNativeMachineIrohFixture(join(happyHomeDir, 'custodian-iroh'));
        const custodianCredentials = { token: await createAccountTokenForTests(shared.custodian.id, { kind: 'account', authority: 'present_user' }), encryption: null } as const;
        const custodianKeys = installationKeyPairFixture();
        const custodianInstallationId = crypto.randomUUID();
        await db.machine.update({ where: { id: shared.machine.id }, data: {
          operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] }, irohMachineEndpoint: { protocolVersions: [1], ...source.endpoint } } } });
        await db.machine.update({ where: { id: brokerMachine.id }, data: { installationId: custodianInstallationId,
          installationPublicKey: custodianKeys.ed25519PublicKey, installationMlDsa65PublicKey: custodianKeys.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(custodianKeys.publicKey), operationProtocolCapabilitiesRevision: 1,
          operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1, 3] }, irohMachineEndpoint: { protocolVersions: [1], ...target.endpoint } } } });
        await presence.connect({ baseUrl: serverUrl, accountId: controllerOwner.id,
          machineId: shared.machine.id, installationId, keys: signing });
        const holderSocket = await presence.connect({ baseUrl: serverUrl, accountId: shared.custodian.id,
          machineId: brokerMachine.id, installationId: custodianInstallationId, keys: custodianKeys });
        const routeSigning = resolvePeerMediationGrantSigningConfig(process.env);
        if (!routeSigning.ok) throw new Error('Home route signing unavailable');
        const trustRoots = [routeSigning.capability];
        const requesterApi = await ApiClient.create(credentials);
        const custodianApi = await ApiClient.create(custodianCredentials);
        brokerExecute = createTeamCredentialBrokerActionPurposeExecutor({ initiatorMachineId: shared.machine.id,
          openTunnel: createProviderBrokerMachineCarrierTunnelOpen({ accountId: shared.recipient.id,
            localMachineId: shared.machine.id, runtime: source, resolveTrustRoots: () => trustRoots }),
          openBroker: (request, signal, requestHeaders) => {
            firstBrokerOpen ??= request;
            latestBrokerOpen = request;
            return runWithServerHttpBaseUrl(
              serverUrl, () => requesterApi.openTeamCredentialProviderBroker(request, { signal, requestHeaders }));
          },
        });
        const custodianHome = join(happyHomeDir, 'custodian');
        const reload = createPluginReloadController({ happyHomeDir: custodianHome });
        onTestFinished(() => reload.shutdown());
        const api = createConnectedServiceCredentialApi(custodianCredentials);
        const getAccountEncryptionMode = () => api.getAccountEncryptionMode();
        const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials: custodianCredentials, getAccountEncryptionMode,
          secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(custodianCredentials) }) });
        const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials: custodianCredentials,
          reloadController: reload, getAccountEncryptionMode, configuration: persistence.configuration });
        const purposes = createDaemonConnectedAccountPurposeBindingRuntime({ establishedRuntimeOwner: established,
          credentialOwnerAccountId: shared.custodian.id, workerMachineId: brokerMachine.id, reloadController: reload,
          qualifiedApi: {
            listAccountsForServices: (services, signal) => listQualifiedConnectedAccountsV4({ token: custodianCredentials.token, services, signal }),
            listAccounts: (service, signal) => listQualifiedConnectedAccountsV4({ token: custodianCredentials.token, service, signal }),
            listGroups: (service, signal) => listQualifiedConnectedAccountGroupsV4({ token: custodianCredentials.token, service, signal }),
            readGroup: (group, signal) => readQualifiedConnectedAccountGroupV4({ token: custodianCredentials.token, group, signal }),
          }, resolveQualifiedConnectedAccountV4Support: async () => resolveQualifiedConnectedAccountAtomicV4Negotiation(
            await fetchServerFeaturesSnapshot({ serverUrl, token: custodianCredentials.token })) });
        const custodian = await createAdmittedPluginRuntimeFixture({ happyHomeDir: custodianHome, controller: reload,
          runtimeOptions: { connectedAccounts: purposes.owner, actionFormConnectedAccounts: purposes,
            scopedActionRuntime: { credentials: custodianCredentials, actionsSettingsProvider: createActionSettingsProvider() } } });
        onTestFinished(custodian.dispose);
        expect(custodian.registry.activatedPluginIds).not.toContain(manifest.id);
        expect(custodian.registry.targetActionInvocations.has(manifest.id, 'options')).toBe(false);
        const unreachable = async (): Promise<never> => { throw new Error('Unrelated model broker port'); };
        const broker = await startDaemonProviderBrokerRuntime({ shareAdmission: plainShareAdmission(), machineId: brokerMachine.id, resolveTrustRoots: () => trustRoots,
          nowMs: Date.now, createRequestId: crypto.randomUUID, resolveRequestPolicy: unreachable, admitRequest: unreachable,
          authorizeModelCatalog: unreachable,
          sourceOwner: createTeamCredentialBrokerSourceOwner({ machineId: brokerMachine.id, custody: { retire: unreachable },
            selectConnectedServicesSourceMember: unreachable, openConnectedServicesSource: unreachable, openProviderConnectionSource: unreachable }),
          actionOperations: { execute: createTeamCredentialBrokerActionExecutor({ purposeBindings: purposes,
            withRuntime: (read, request) => withTeamCredentialActionRuntime({ native: custodian.lease, action: request.action,
              account: { happyHomeDir: custodianHome, signal: request.signal, purposeBindings: purposes,
                accountExecution: { credentials: custodianCredentials, serverUrl, serverId: 'two-account-home', serverIdentityId: homeId,
                  machineId: brokerMachine.id, explicitMachineId: brokerMachine.id, isCurrent: () => !request.signal.aborted } },
            }, registry => {
              if (registry !== custodian.lease.registry) {
                accountCompositions++;
                expect(registry.activatedPluginIds).not.toContain(manifest.id);
                expect(registry.targetActionInvocations.has(manifest.id, 'options')).toBe(false);
                brokerHost = readHostSelection(registry, request.action);
              }
              return read(registry);
            }) }),
            admit: async (request, signal) => {
              brokerAdmissions++;
              return await runWithServerHttpBaseUrl(
                serverUrl, () => custodianApi.admitTeamCredentialProviderBrokerRequest(request, { signal }));
            } },
        });
        onTestFinished(broker.close);
        if (manifest.id === HETZNER.id) {
          const holderClient = new ApiMachineClient(custodianCredentials.token, {
            id: brokerMachine.id, encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy',
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
          }, undefined, { resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl, token: custodianCredentials.token }) });
          // Use the fixture's authenticated socket so publication reaches the real Home Machine owner.
          Reflect.set(holderClient, 'socket', holderSocket);
          Reflect.set(holderClient, 'activeTransportGeneration', 1);
          Reflect.set(holderClient, 'currentIrohMachineEndpoint', target.endpoint);
          publishBrokerIngress = async () => {
            await holderClient.setProviderBrokerIngressLive(true, broker.accountConnectionIngress,
              broker.actionOperationIngress === true, broker.quotaReadIngress === true);
          };
        }
        const admission = await startPeerMediationLoopbackServer({ nowMs: Date.now, trustRoots,
          endpointExpiresAt: Date.now() + 300_000, expected: { accountId: shared.custodian.id, machineId: brokerMachine.id,
            flowKind: 'machine_rpc', routeKind: 'loopback_direct', endpointFingerprint: target.endpoint.endpointId },
          irohMachineAdmission: { localEndpointId: target.endpoint.endpointId, role: 'acceptor', allowedFlows: [],
            resolveApplicationTarget: async () => null, resolveProviderBrokerApplicationTarget: broker.resolveProviderBrokerApplicationTarget } });
        onTestFinished(admission.stop);
        await target.startAttemptAcceptor({ admissionPort: Number(new URL(admission.url).port) });
      }
      const account = await resolveAccountExecutionRuntime({ happyHomeDir, credentialRuntimeRegistry: native.registry,
        ...(brokerExecute ? { executeTeamCredentialBrokerAction: brokerExecute } : {}),
        accountExecution: { credentials, serverUrl, serverId: 'two-account-home', serverIdentityId: homeId,
          machineId: shared.machine.id, explicitMachineId: shared.machine.id,
          savedSecretOperationContext, isCurrent: () => true } });
      onTestFinished(() => account.registry.dispose());
      expect(account.registry.executionRealm).toBe('account');
      if (!account.purposeRuntime) throw new Error('Real requester purpose runtime unavailable');
      if (brokerRealm && (role === 'options' || role === 'acquire')) {
        // Home signs the executing installation's loaded declaration for the V3 carrier.
        const published = account.registry.contributes.pluginDeclarations?.find(entry => entry.pluginId === manifest.id)?.manifest;
        if (!published) throw new Error('Missing provisioner declaration on the requester Account host');
        const loadedDeclaration = createReleaseLessDeclarationV1(published);
        await db.accountPluginIntent.update({ where: { accountId_pluginId: { accountId: shared.recipient.id, pluginId: manifest.id } },
          data: { releaseLessDeclaration: loadedDeclaration } });
        await db.pluginMachineMaterialization.updateMany({ where: { machineId: controller.machineId, pluginId: manifest.id },
          data: { archiveDigestSha256: loadedDeclaration.manifestDigestSha256 } });
      }
      const createRequesterFormOptionsReader = () => {
        const api = createConnectedServiceCredentialApi(credentials);
        const getAccountEncryptionMode = () => api.getAccountEncryptionMode();
        const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials, getAccountEncryptionMode,
          secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(credentials) }) });
        return createDaemonConnectedAccountPurposeBindingRuntime({
          reloadController: native.controller,
          establishedRuntimeOwner: createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials,
            reloadController: native.controller, getAccountEncryptionMode, configuration: persistence.configuration }),
          resolveQualifiedConnectedAccountV4Support: async () => resolveQualifiedConnectedAccountAtomicV4Negotiation(
            await fetchServerFeaturesSnapshot({ serverUrl, token: credentials.token })),
          listTeamResources: createConnectedAccountActionTeamResourceCatalogReader({
            homeDomainAction: createAccountServerActionDeps({ token: credentials.token, credentials,
              serverId: 'two-account-home', serverHttpBaseUrl: serverUrl }).homeDomainAction!,
            privateLabelOpen: createCliPrivateLabelActionOpener(credentials),
          }),
        }).createActionFormConnectedAccountOptionsReader;
      };
      const authority = createManagedProviderOperationAuthority({ materializationBaseDir: happyHomeDir,
        purposeBindingOwner: account.purposeRuntime.purposes,
        ...(manifest.id === HETZNER.id ? { createActionFormConnectedAccountOptionsReader: createRequesterFormOptionsReader() } : {}),
        requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(),
        resolveRequestAuthHttpPort: () => { throw new Error('These provider Actions declare no request-auth uses'); },
        createRedactionLease: () => createProviderRedactionLease({ values: [] }) });
      const driverInput = { credentials, token: credentials.token, serverUrl, homeId,
        controller, runtimeRegistry: native.registry, managedProviderOperationAuthority: authority,
        externalActionMachineRequestPrivateKey: signing.secretKey,
        resolveAccountRuntime: async () => ({ runtimeRegistry: account.registry, managedProviderOperationAuthority: authority }),
        homeTarget: resolveHomeTargetFromDescriptor({ descriptor: { v: 1, homeServerIdentityId: homeId,
          canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https' as const, url: serverUrl }] }, authority: 'current_connection' }) };
      const options = { requestId, context, signal };
      let invoke: () => Promise<unknown>;
      let invokeAgentOptions: (() => Promise<ActionExecuteResult>) | undefined;
      const adapter = createDaemonManagedMachineActionAdapter({ credentials, machineId: controller.machineId,
        serverBaseUrl: serverUrl, serverId: 'two-account-home',
        ...(brokerExecute ? { executeTeamCredentialBrokerAction: brokerExecute } : {}),
        installationIdentity: { installationId, privateKey: signing.secretKey }, managedProviderOperationAuthority: authority,
        resolveCurrentMachineExecutionOriginContext: createCurrentMachineExecutionOriginContextResolver({ serverUrl,
          resolveCurrentMachineId: () => controller.machineId, resolveCurrentServerIdentityId: () => homeId }),
        acquireRuntimeRegistryLease: () => native.controller.acquireRuntimeRegistry() });
      if (role !== 'acquire') {
        invoke = () => adapter({ actionId: `machines.provisioners.${role}`, input, context, signal: options.signal });
      }
      else {
        const client = createManagedMachineControllerClient(driverInput, options, 'machines.managed.acquire');
        const admitted = await client.post('/v1/machines/managed/controller/admit', { input: acquireInput, requestId, continuationPresent: false }, ManagedAdmissionOutputV1Schema);
        let retained = admitted.machine;
        if (cloudSsh) {
          const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
            privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
          const resourceId = crypto.randomUUID();
          const value = createManagedBootstrapSshCredential({ bootstrapPrivateKey: privateKey, randomBytes });
          sshCredential = readManagedBootstrapCredential(value);
          const content = { v: 1 as const, name: 'Managed machine bootstrap', kind: 'other' as const, value };
          retained = await client.row('create-bootstrap-credential', { ...client.correlation(retained), credential: {
            resourceId, displayName: content.name, kind: content.kind, encryptionMode: 'plain',
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }),
            accountGrants: [], teamGrants: [], groupGrants: [], keyEnvelopes: [],
          } });
        }
        retained = (await client.submit(retained)).machine;
        const invocation = createManagedNativeInvocation({ input: driverInput, options, client, machine: retained,
          action: 'machines.managed.acquire' }, () => retained);
        invoke = async () => {
          const guestHostPublicKey = sshCredential && (mismatchedGuestPin
            ? readManagedBootstrapCredential(createManagedBootstrapSshCredential({
              bootstrapPrivateKey: sshCredential.bootstrapPrivateKey, randomBytes,
            })).guestHostPublicKey : sshCredential.guestHostPublicKey);
          const acquired = AcquireResultV1Schema.parse(await invocation.invoke('acquire', { launch: choices, managedId: retained.id,
            ...(sshCredential ? { bootstrapPublicKey: sshPublicKey(sshCredential.bootstrapPrivateKey),
              guestHostPublicKey } : {}),
          }));
          if (acquired.kind !== 'bound' && acquired.kind !== 'pending') throw new Error('Provider did not allocate the admitted native resource');
          retained = await client.reportIssuedAcquireFact(retained, acquired);
          expect(retained).toMatchObject({ id: admitted.machine.id, custodianAccountId: shared.recipient.id,
            allocation: 'bound' });
          return acquired;
        };
      }
      if (signedControlOptions) {
        if (!shared.broker) throw new Error('Missing fixture broker Machine');
        const brokerMachineId = shared.broker.id;
        const makeExecutor = (requester?: RequesterAccountActionContext) => createCliActionExecutorFromCredentials({
          credentials: requester?.credentials ?? credentials, machineId: controller.machineId, serverId: 'two-account-home',
          serverApiUrl: serverUrl, serverIdentityId: homeId, managedMachineAction: adapter,
          pluginActionExecutionOwner: 'current_process', actionsSettingsProvider: createActionSettingsProvider(),
        });
        const executor = makeExecutor();
        const resolveTarget = createDaemonExternalActionTargetResolver({ credentials });
        // Only the Home-to-Machine RPC transport is replaced, keeping real admission and the receiver.
        receiveAction = async request => {
          const dispatched = ExternalActionDaemonDispatchRequestSchema.parse(request.callParams);
          const execution = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: dispatched.actionId, envelope: dispatched.envelope,
            principal: dispatched.principal, executionAuthorization: dispatched.executionAuthorization,
            currentMachineId: controller.machineId, currentInstallationId: installationId,
            currentServerId: 'two-account-home', currentServerHttpBaseUrl: serverUrl, currentAccountId: shared.recipient.id,
            ...(request.machineAdmission ? { machineAdmission: request.machineAdmission } : {}),
            externalActionMachineRequestPrivateKey: signing.secretKey,
            verifyExecutionAuthorization: verification => verifyExternalActionExecutionAuthorizationCurrent({ ...verification,
              installationId, privateKey: signing.secretKey, serverHttpBaseUrl: serverUrl }), executor, resolveTarget,
            prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ authorization: request.authorization,
              purpose: { kind: 'external_action' }, machineId: controller.machineId, installationId,
              installationPrivateKey: signing.secretKey, serverId: 'two-account-home', serverIdentityId: homeId,
              serverHttpBaseUrl: serverUrl, ownCredentials: credentials, isCurrent: async () => true, createExecutor: makeExecutor }),
          });
          return { ok: true, result: execution.kind === 'response' ? createExternalActionDaemonDispatchResponse(execution.prepared) : execution };
        };
        const control = createDaemonControlApp({ machineId: controller.machineId, getChildren: () => [],
          stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => { throw new Error('Unexpected spawn'); },
          requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'test-control-token',
          externalActionApi: { receivingCustody: testAccountActionCustody, currentServerId: 'two-account-home', currentAccountId: shared.recipient.id,
            currentServerHttpBaseUrl: serverUrl, verifyPat: async () => { throw new Error('Unexpected PAT verification'); },
            executor, resolveTarget,
            executeOriginalAccountAction: request => dispatchOriginalAccountAction({ credentials, serverHttpBaseUrl: serverUrl,
              serverIdentityId: homeId, actionId: request.actionId, input: request.input, requestId: request.actionRequestId ?? crypto.randomUUID(),
              target: request.target ?? { kind: 'machine', machineId: controller.machineId },
              invocation: { caller: { kind: 'host' }, surface: request.surface ?? 'cli', authority: request.authority },
              authority: request.authority, signal: request.signal }),
          } });
        onTestFinished(() => control.close());
        const invokeLocalOptions = () => control.inject({ method: 'POST', url: SIGNED_ROOT_ACTION_EXECUTE_PATH,
          headers: { 'x-happier-daemon-token': 'test-control-token' }, payload: { actionId: rootActionId,
            actionRequestId: crypto.randomUUID(), target: authorization.binding.target, input } });
        const recipientSession = await db.session.create({ data: { accountId: shared.recipient.id, tag: crypto.randomUUID(),
          encryptionMode: 'plain', metadata: '{}' } });
        const foreignSession = await db.session.create({ data: { accountId: shared.custodian.id, tag: crypto.randomUUID(),
          encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: shared.recipient.id, machineId: controller.machineId,
          sessionId: recipientSession.id, data: 'fixture-session-source' } });
        const resolvePublisher = app.resolveCurrentSessionMachine;
        // Provide the observed Session publisher at the socket boundary. Home still checks the signed origin and persisted access.
        app.resolveCurrentSessionMachine = async request => request.accountId === shared.recipient.id && request.sessionId === recipientSession.id
          ? controller.machineId : await resolvePublisher?.(request) ?? null;
        const prepareAgentOptions = async (sessionId: string) => {
          const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1, requestId: crypto.randomUUID(),
            caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'options-turn', callerPermissionMode: 'default' });
          return await prepareExternalActionRequesterAccountAuthorizationResult({ actionId: rootActionId, input,
            requestId: sessionActionOrigin.requestId, target: authorization.binding.target, machineId: controller.machineId,
            sourceMachineId: controller.machineId, accountId: shared.recipient.id, accountEncryptionMode: 'plain',
            tokenEpochHint: shared.recipient.tokenEpoch, token: credentials.token, sessionActionOrigin, serverId: 'two-account-home',
            serverIdentityId: homeId, serverHttpBaseUrl: serverUrl, installationId, privateKey: signing.secretKey });
        };
        invokeAgentOptions = async () => {
          const prepared = await prepareAgentOptions(recipientSession.id);
          expect(prepared).toMatchObject({ authorization: { binding: { accountId: shared.recipient.id,
            sessionActionOrigin: { caller: { sessionId: recipientSession.id } } } } });
          if (!('authorization' in prepared)) throw new Error('Session Action authorization was refused');
          const { binding } = prepared.authorization;
          return await executor.execute('machines.provisioners.options', input, { surface: 'agent', authority: 'account_automation',
            actionCaller: binding.sessionActionOrigin?.caller, runtimeAccountId: binding.accountId,
            actionRequestId: binding.requestId, serverId: 'two-account-home', serverIdentityId: homeId,
            externalActionTarget: binding.target, externalActionExecutionAuthorization: prepared.authorization,
            originalActionEnvelope: prepared.envelope });
        };
        const machine = await db.machine.findUniqueOrThrow({ where: { id: brokerMachineId } });
        await db.machine.update({ where: { id: brokerMachineId }, data: { operationProtocolCapabilities: {
          ...machine.operationProtocolCapabilities as object, providerBrokerIngress: { protocolVersions: [1] },
        } } });
        const effectsBeforeRefusal = provider.request.mock.calls.length;
        const obsolete = await invokeLocalOptions();
        expect(obsolete.json()).toMatchObject({ ok: false, errorCode: 'update_required', effectAttempted: false });
        await expect(invokeAgentOptions()).resolves.toMatchObject({ ok: false, errorCode: 'update_required', effectAttempted: false });
        await expect(prepareAgentOptions(foreignSession.id)).resolves.toMatchObject({ ok: false, phase: 'mint', code: 'credential_scope_denied' });
        expect(provider.request).toHaveBeenCalledTimes(effectsBeforeRefusal);
        if (publishBrokerIngress) {
          await publishBrokerIngress();
          const advertised = await db.machine.findUniqueOrThrow({ where: { id: brokerMachineId } });
          expect(advertised.operationProtocolCapabilities).toMatchObject({ providerBrokerIngress: { protocolVersions: [1, 3] } });
          const listed = await adapter({ actionId: 'machines.provisioners.list', input: { homeId, controller, contribution },
            context: { surface: 'ui', actionRequestId: crypto.randomUUID() } });
          expect(listed).toMatchObject({ provisioners: [{ contribution, credentialPurposes: [
            { options: [expect.objectContaining({ value: { teamId: shared.team.id, selection: input.credentials[0]!.selection } })] },
          ] }] });
        } else {
          await db.machine.update({ where: { id: brokerMachineId }, data: {
            operationProtocolCapabilities: { ...machine.operationProtocolCapabilities as object },
          } });
        }
        invoke = async () => {
          const result = (await invokeLocalOptions()).json();
          if (!result.ok) throw Object.assign(new Error(result.errorCode), { code: result.errorCode });
          return result.result;
        };
      }
      expect(accountCompositions).toBe(0);
      if (mismatchedGuestPin) {
        await expect(invoke()).rejects.toMatchObject({ code: 'resource_forbidden' });
        expect(provider.request).not.toHaveBeenCalled();
        expect(materialRequests).toHaveLength(0);
        expect(brokerAdmissions).toBe(1);
        return;
      }
      let outcome: unknown;
      try { outcome = await invoke(); }
      catch (cause) {
        throw new Error(`Native ${manifest.id}/${role} refused: ${JSON.stringify({ materialAdmissions: materialRequests.length,
          providerRequests: provider.request.mock.calls.map(([url, init]) => ({ method: init?.method ?? 'GET', path: new URL(url).pathname })),
          providerBoundaryFailures: provider.failures,
          httpFailures: diagnosticLog.mock.calls.filter(([message]) => message === '[connected-account-http-failure]')
            .map(([, failure]) => readActionFailureCauseV1(failure)),
          generationFailures: diagnosticLog.mock.calls.filter(([message]) => message === 'Plugin Action generation refused')
            .flatMap(([, failure]) => failure && typeof failure === 'object' && 'reason' in failure
              && typeof failure.reason === 'string' ? [{ reason: failure.reason }] : []) })}`, { cause });
      }
      if (role === 'check') expect(outcome).toMatchObject({ available: true });
      if (role === 'acquire') expect(outcome).toMatchObject({ kind: 'bound' });
      if (role === 'options') expect(outcome).toMatchObject(expectedOptions);
      expect(accountCompositions).toBe(brokerRealm ? 1 : 0);
      // The custodian's brokered host and the requester's managed receiver host
      // come from one Account composition owner: same realm, manifest and Action declaration.
      if (brokerRealm) {
        expect(brokerHost).toMatchObject({ realm: 'account', manifest: { id: manifest.id }, declaration: { execution: { target: 'account' } } });
        expect(brokerHost).toEqual(readHostSelection(account.registry, { pluginId: manifest.id, localId: role }));
      }
      if (manifest.id === AGENT37.id && role === 'options') {
        expect(provider.request).not.toHaveBeenCalled();
      } else {
        expect(provider.request).toHaveBeenCalled();
      }
      expect(provider.failures).toEqual([]);
      expect(materialRequests).toHaveLength(brokerRealm ? 0 : 1);
      expect(brokerAdmissions).toBe(brokerRealm ? 1 : 0);
      if (!brokerRealm) expect(materialRequests[0]).toMatchObject({ consumer: { kind: 'action_operation', operationId: requestId,
        actionId: `${manifest.id}/actions/${role}`, pluginVersion: manifest.version,
        purpose: { consumer: { pluginId: manifest.id, localId: role }, purpose: 'cloud-api' } } });
      expect(JSON.stringify(outcome)).not.toContain('shared-token');
      expect(authorization.binding.accountId).toBe(shared.recipient.id);
      if (invokeAgentOptions) {
        await expect(invokeAgentOptions()).resolves.toMatchObject({ ok: true, result: expectedOptions });
      }
      if (role === 'check' && brokerRealm) {
        if (!firstBrokerOpen) throw new Error('Check did not send a broker Open');
        const url = PROVIDER_BROKER_OPEN_HTTP_PATH_V1;
        const unsigned = await app.inject({ method: 'POST', url, payload: firstBrokerOpen,
          headers: { authorization: `Bearer ${credentials.token}` } });
        expect(unsigned.statusCode).toBe(200);
        expect(ProviderBrokerActionOpenResponseV3Schema.parse(unsigned.json()))
          .toEqual({ ok: false, reasonCode: 'resource_forbidden' });

        const payload = { ...firstBrokerOpen, consumer: { ...firstBrokerOpen.consumer, operationId: crypto.randomUUID() } };
        const headers = createExternalActionAuthorizedRequestHeaders({ authorization, target: authorization.binding.target,
          installationId, privateKey: signing.secretKey, effectActionId: rootActionId, method: 'POST', path: url, body: payload });
        const wrongOperation = await app.inject({ method: 'POST', url, headers, payload });
        expect(wrongOperation.statusCode).toBe(401);
        expect(wrongOperation.json()).toMatchObject({ authorizationRefusal: 'managed_machine_purpose' });

        const sessionBoundHeaders = createExternalActionAuthorizedRequestHeaders({ authorization, target: authorization.binding.target,
          installationId, privateKey: signing.secretKey, effectActionId: rootActionId, method: 'POST',
          path: sessionBoundPath, body: firstBrokerOpen });
        const wrongRoute = await app.inject({ method: 'POST', url: sessionBoundPath, headers: sessionBoundHeaders, payload: firstBrokerOpen });
        expect(wrongRoute.statusCode).toBe(401);
        expect(wrongRoute.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });

        const undeclared = { ...firstBrokerOpen, consumer: { ...firstBrokerOpen.consumer,
          actionId: `${manifest.id}/actions/undeclared`, purpose: { ...firstBrokerOpen.consumer.purpose,
            consumer: { pluginId: manifest.id, localId: 'undeclared' } } } };
        const undeclaredHeaders = createExternalActionAuthorizedRequestHeaders({ authorization, target: authorization.binding.target,
          installationId, privateKey: signing.secretKey, effectActionId: rootActionId, method: 'POST', path: url, body: undeclared });
        const absent = await app.inject({ method: 'POST', url, headers: undeclaredHeaders, payload: undeclared });
        expect(absent.statusCode).toBe(200);
        expect(ProviderBrokerActionOpenResponseV3Schema.parse(absent.json()))
          .toEqual({ ok: false, reasonCode: 'action_not_declared' });
        expect(brokerAdmissions).toBe(1);
      }
      if (manifest.id === HETZNER.id && role === 'acquire' && brokerRealm) {
        const signedContext = async (actionId: typeof MANAGED_ACQUIRE_ACTION_ID_V1 | typeof MANAGED_INSPECT_ACTION_ID_V1 | typeof MANAGED_DELETE_ACTION_ID_V1,
          actionInput: unknown): Promise<ActionExecutorContext> => {
          const actionRequestId = crypto.randomUUID();
          const response = await app.inject({ method: 'POST', url: `/v1/actions/${actionId}/execution-authorization`,
            headers: { authorization: `Bearer ${credentials.token}` }, payload: { v: 1, machineId: controller.machineId,
              envelope: { v: 1, requestId: actionRequestId, target: authorization.binding.target, input: actionInput } } });
          expect(response.statusCode, response.body).toBe(200);
          const grant = ExternalActionExecutionAuthorizationV1Schema.parse(response.json());
          Object.defineProperty(grant, 'requesterHttpProjection', { value: {
            ...authorization.requesterHttpProjection!,
            createRequestHeaders: async (request: Parameters<NonNullable<typeof grant.requesterHttpProjection>['createRequestHeaders']>[0]) =>
              createExternalActionAuthorizedRequestHeaders({ authorization: grant, target: grant.binding.target,
                installationId, privateKey: signing.secretKey, ...request }),
          } satisfies NonNullable<typeof grant.requesterHttpProjection> });
          return { ...context, actionRequestId, externalActionExecutionAuthorization: grant,
            operationAcceptance: { operationId: actionRequestId, accept() {} } };
        };
        const interruptedAcquire = async () => {
          const acquireContext = await signedContext(MANAGED_ACQUIRE_ACTION_ID_V1, acquireInput);
          const requestId = acquireContext.actionRequestId!;
          const client = createManagedMachineControllerClient(driverInput, { ...options, requestId, context: acquireContext }, MANAGED_ACQUIRE_ACTION_ID_V1);
          const admitted = await client.post('/v1/machines/managed/controller/admit', {
            input: acquireInput, requestId, continuationPresent: false,
          }, ManagedAdmissionOutputV1Schema);
          const { machine } = await client.submit(admitted.machine);
          expect(machine).toMatchObject({ allocation: 'may-exist' });
          // Reproduce the cut's retained canceled row before any vendor resource is created.
          return db.managedMachine.update({ where: { id: machine.id }, data: {
            creationState: 'canceled', desired: 'delete', desiredWhen: 'now',
            cleanup: { disposition: 'pending', reason: 'delete_requested' },
          } });
        };
        const inspectMachine = await interruptedAcquire();
        const inspectInput = { homeId, managedId: inspectMachine.id };
        const inspectContext = await signedContext(MANAGED_INSPECT_ACTION_ID_V1, inspectInput);
        const runInspect = () => adapter({ actionId: MANAGED_INSPECT_ACTION_ID_V1, input: inspectInput,
          context: inspectContext, signal: options.signal });
        await expect(runInspect()).resolves.toMatchObject({ machine: { id: inspectMachine.id,
          allocation: 'confirmed-absent', observation: { availability: 'absent' } } });
        const inspectOpen = latestBrokerOpen;
        if (!inspectOpen) throw new Error('Inspect did not open the broker');
        expect(inspectOpen.consumer.actionId).toBe(`${manifest.id}/actions/reconcile`);

        const deleteMachine = await interruptedAcquire();
        const deleteInput = { homeId, managedId: deleteMachine.id, intent: 'delete' as const, when: 'now' as const,
          expectedRevision: deleteMachine.intentRevision, reviewedDependencies: true as const };
        const deleteContext = await signedContext(MANAGED_DELETE_ACTION_ID_V1, deleteInput);
        await adapter({ actionId: MANAGED_DELETE_ACTION_ID_V1, input: deleteInput, context: deleteContext, signal: options.signal });
        expect(await db.managedMachine.findUniqueOrThrow({ where: { id: deleteMachine.id } })).toMatchObject({
          allocation: 'confirmed-absent', cleanup: null, resource: null, nativeOperationRef: null,
        });

        const openAsInspect = async (payload: ProviderBrokerActionOpenRequestV3) => {
          const grant = inspectContext.externalActionExecutionAuthorization!;
          const url = PROVIDER_BROKER_OPEN_HTTP_PATH_V1;
          const headers = createExternalActionAuthorizedRequestHeaders({ authorization: grant, target: grant.binding.target,
            installationId, privateKey: signing.secretKey, effectActionId: MANAGED_INSPECT_ACTION_ID_V1, method: 'POST', path: url, body: payload });
          const response = await app.inject({ method: 'POST', url, headers, payload });
          expect(response.statusCode, response.body).toBe(200);
          return ProviderBrokerActionOpenResponseV3Schema.parse(response.json());
        };
        const beforeRefusal = provider.request.mock.calls.length;
        expect(await openAsInspect({ ...inspectOpen, consumer: { ...inspectOpen.consumer, actionId: `${manifest.id}/actions/destroy`,
          purpose: { ...inspectOpen.consumer.purpose, consumer: { pluginId: manifest.id, localId: 'destroy' } } } }))
          .toEqual({ ok: false, reasonCode: 'action_not_declared' });
        await db.teamCredentialResource.update({ where: { id: shared.resource.id }, data: { memberGrants: { deleteMany: {} } } });
        expect(await openAsInspect(inspectOpen)).toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect(provider.request).toHaveBeenCalledTimes(beforeRefusal);
        return;
      }
      await db.teamCredentialResource.update({ where: { id: shared.resource.id }, data: { memberGrants: { deleteMany: {} } } });
      const effectsBeforeRevocation = provider.request.mock.calls.length;
      await expect(invoke()).rejects.toMatchObject({ code: brokerRealm ? 'resource_forbidden' : role === 'options'
        ? 'plugin_connected_account_direct_access_removed' : 'admission_unavailable' });
      expect(provider.request).toHaveBeenCalledTimes(effectsBeforeRevocation);
    });
  }, 180_000);
});
