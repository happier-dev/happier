import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { plainShareAdmission, recordedShareAdmission, shareEntry } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { createDeploymentArtifactForHost } from '@/deployments/createArtifactForHost';
import { startGitSmartHttpFixture } from '@/testkit/scm/gitSmartHttpFixture';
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
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { decodeBase64 } from 'privacy-kit';
import type { StoredCredentials } from '@/persistence';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { createMachineDataEncryptionKeyV1, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { encodePluginUiArtifactArchiveBodyV1 } from '@happier-dev/protocol/plugins/ui';
import { readDeclaredPackageAssetsV1 } from '@happier-dev/protocol/plugins/availability/packageAssetV1';
import { buildAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createHostActionOperationRuntime, type HostActionOperationRuntime } from '@/daemon/actionOperations';
import { createRequesterAccountOperationContext } from '@/daemon/externalActions/executionAdmission';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import * as machineServices from '../../../../../packages/plugins/machine-services/src/index';
import { createRequesterBoundDeploymentActionDeps } from '@/daemon/externalActions/deploymentActionDeps';
import { executeScmSourceReadForRequester, type ExecuteScmSourceReadAction } from '@/scm/hostingProviders/resolveRefForHost';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createOwnServerDeploymentRuntimeForHost } from '@/deployments/targets/ownServer/ownServerDeploymentHostRuntime';
import * as github from '../../../../../packages/plugins/scm-github/src/index';
import * as vercel from '../../../../../packages/plugins/deploy-vercel/src/index';
import { PLUGIN as VERCEL_MACHINE_PLUGIN, PLUGIN_MANIFEST as VERCEL_MACHINE } from '../../../../../packages/plugins/machine-vercel/src/manifest';
import { EXTERNAL_ACTION_REVIEWED_CHILD_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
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
import { createTeamCredentialDeploymentSourceHandoff } from './teamCredentialDeploymentSourceHandoff';
import { projectConnectedAccountActionFormOptions } from '@happier-dev/cli-common/connectedAccounts';
import { connectedAccountActionFormSelectionV1JsonSchema } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';

const brokerProvider = vi.hoisted(() => ({ requests: [] as Array<{ authorization: string | null; body: string | undefined }> }));
const vercelProvider = vi.hoisted(() => ({
  requests: [] as Array<{ method: string; path: string; authorization: string | null }>,
  deployments: [] as string[],
  /** The commit that the next Deploy has to name. */
  expectedCommit: '1234567890123456789012345678901234567890',
  uploadedFiles: [] as string[],
  servingDeployment: null as string | null,
  projectDeleted: false,
  variables: [] as { id: string; key: string; value: string; target: string[]; type: string; updatedAt: number }[],
  fetch(url: string, init?: { headers?: HeadersInit; method?: string; body?: unknown }) {
    const { pathname: path } = new URL(url);
    vercelProvider.requests.push({ method: init?.method ?? 'GET', path,
      authorization: new Headers(init?.headers).get('authorization') });
    if (path === '/v11/projects' && init?.method === 'POST') {
      // Vercel answers with the Git link it made for a project created from a repository.
      const body = typeof init.body === 'string' ? init.body
        : init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : '{}';
      return Response.json({ id: 'prj_orders', accountId: 'team_orders', name: 'orders', ...(JSON.parse(body).gitRepository
        ? { link: { type: 'github', org: 'team', repo: 'orders', repoId: '123', productionBranch: 'main' } } : {}) });
    }
    if (path === '/v10/projects') return Response.json({ projects: [{ id: 'prj_orders', accountId: 'team_orders', name: 'orders' }], pagination: { next: null } });
    if (path === '/v9/projects/prj_orders/custom-environments') return Response.json({ environments: [] });
    if (path === '/v9/projects/prj_orders' && init?.method === 'DELETE') {
      vercelProvider.projectDeleted = true;
      return new Response(null, { status: 204 });
    }
    if (path === '/v9/projects/prj_orders' && vercelProvider.projectDeleted) {
      return Response.json({ error: { code: 'not_found' } }, { status: 404 });
    }
    if (path === '/v9/projects/prj_orders') return Response.json({ id: 'prj_orders', accountId: 'team_orders', name: 'orders',
      link: { type: 'github', org: 'team', repo: 'orders', repoId: '123', productionBranch: 'main' },
      ...(vercelProvider.servingDeployment
        ? { targets: { production: { id: vercelProvider.servingDeployment, aliasAssigned: true, alias: ['orders.vercel.app'] } } } : {}) });
    if (path === '/v2/files' && init?.method === 'POST' && init.body instanceof Uint8Array) {
      vercelProvider.uploadedFiles.push(new TextDecoder().decode(init.body));
      return Response.json({});
    }
    if (path === '/v13/deployments' && init?.method === 'POST') {
      const body = typeof init.body === 'string' ? init.body
        : init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : undefined;
      if (!body) throw new Error('Expected Vercel deployment JSON');
      const deployment = JSON.parse(body);
      expect(deployment).toMatchObject({ project: 'prj_orders', target: 'production' });
      if (deployment.files) expect(deployment.files).toContainEqual(expect.objectContaining({ file: 'index.html' }));
      else expect(deployment.gitSource).toMatchObject({ type: 'github', repoId: '123',
        ref: vercelProvider.expectedCommit, sha: vercelProvider.expectedCommit });
      const id = `dpl_orders_${vercelProvider.deployments.length + 1}`;
      vercelProvider.deployments.push(id);
      return Response.json({ id, projectId: 'prj_orders', readyState: 'BUILDING' });
    }
    const rollback = /^\/v1\/projects\/prj_orders\/rollback\/([^/]+)$/u.exec(path);
    if (init?.method === 'POST' && rollback && vercelProvider.deployments.includes(rollback[1]!)) {
      vercelProvider.servingDeployment = rollback[1]!;
      return Response.json({});
    }
    const events = /^\/v3\/deployments\/([^/]+)\/events$/u.exec(path);
    if (events && vercelProvider.deployments.includes(events[1]!)) {
      return Response.json([{ type: 'stdout', payload: { text: `Built ${events[1]}` } }]);
    }
    const deploymentId = path.slice('/v13/deployments/'.length);
    if (path.startsWith('/v13/deployments/') && vercelProvider.deployments.includes(deploymentId)) {
      if (deploymentId === vercelProvider.deployments.at(-1)) vercelProvider.servingDeployment = deploymentId;
      return Response.json({ id: deploymentId, projectId: 'prj_orders', target: 'production', readyState: 'READY',
        aliasAssigned: true, url: `${deploymentId}.vercel.app` });
    }
    if (path === '/v1/integrations/search-repo') return Response.json({ repos: [{ id: '123', provider: 'github', namespace: 'team', slug: 'orders' }] });
    if (path === '/v10/projects/prj_orders/env' && init?.method === 'POST') {
      const body = typeof init.body === 'string' ? init.body
        : init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : undefined;
      if (!body) throw new Error('Expected Vercel variable JSON');
      const variable = { ...JSON.parse(body), id: 'env_orders_label', updatedAt: 1 };
      vercelProvider.variables.push(variable);
      return Response.json({ created: variable });
    }
    if (path === '/v10/projects/prj_orders/env') return Response.json({ envs: vercelProvider.variables });
    if (path === '/v7/deployments') return Response.json({ deployments: [], pagination: { count: 0, next: null, prev: null } });
    throw new Error(`Unexpected Vercel provider path ${path}`);
  },
}));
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
    if (new URL(String(url)).origin === 'https://api.vercel.com') return vercelProvider.fetch(String(url), { headers: init?.headers as HeadersInit, method: init?.method, body: init?.body });
    if (String(url) === 'https://backboard.railway.com/graphql/v2') return railwayProvider.fetch({ headers: init?.headers as HeadersInit, body: init?.body });
    if (new URL(String(url)).origin !== 'https://cloud.example.test') return await original.fetch(url, init);
    brokerProvider.requests.push({ authorization: new Headers(init?.headers as HeadersInit).get('authorization'),
      body: typeof init?.body === 'string' ? init.body : undefined });
    return Response.json({ region: 'eu', requesterVisible: true });
  } };
});


export async function startTeamCredentialActionRuntimeFixture({ personalShare, railwayRole, vercelTeam = false, requesterMode = 'plain', custodianMode = 'plain', privateGithub = false }: Readonly<{
  personalShare: boolean;
  railwayRole: 'member' | 'owner' | null;
  vercelTeam?: boolean;
  requesterMode?: 'plain' | 'e2ee';
  custodianMode?: 'plain' | 'e2ee';
  privateGithub?: boolean;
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
    HAPPIER_FEATURE_CONNECTED_SERVICES__ENABLED: '1',
    ...(vercelTeam ? { HAPPIER_FEATURE_PROJECTS__ENABLED: '1', HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1' } : {}), HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1', HAPPIER_SERVER_IDENTITY_ID: homeId,
  } });
  let closePresence: (() => Promise<void>) | undefined;
  onTestFinished(async () => {
    try { await closePresence?.(); }
    finally { await home.close(); }
  });
  const createEncryptedAccount = async () => {
    const { createEnrolledE2eeFixtureAccount }: typeof import('../../../../server/sources/testkit/accountEncryption') =
      await import(server + 'testkit/accountEncryption');
    return await createEnrolledE2eeFixtureAccount();
  };
  const encryptedRequester = requesterMode === 'e2ee' ? await createEncryptedAccount() : null;
  const encryptedCustodian = custodianMode === 'e2ee' ? await createEncryptedAccount() : null;
  const sealAsCustodian = async (kind: 'credential' | 'configuration', payload: unknown) => {
    if (!encryptedCustodian) throw new Error('Missing encrypted custodian');
    const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: encryptedCustodian.id } });
    return sealQualifiedConnectedAccountContentEnvelope({ kind, accountMode: 'e2ee', payload, randomBytes: nacl.randomBytes,
      material: encryptedCustodian.cliEncryption,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }) });
  };
  const portable = vercelTeam ? { deployment: vercel, machine: VERCEL_MACHINE, activateMachine: VERCEL_MACHINE_PLUGIN.activate, platform: 'vercel' }
    : railwayRole ? { deployment: railway, machine: RAILWAY_MACHINE, activateMachine: RAILWAY_MACHINE_PLUGIN.activate, platform: 'railway' } : null;
  const manifest = portable ? portable.deployment.manifest : PluginManifestV2Schema.parse({ schemaVersion: 2, id: 'example.cloud', version: '1.0.0',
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
    ...(encryptedCustodian ? { encryptedCustodian: { accountId: encryptedCustodian.id,
      sealCredential: (payload: unknown) => sealAsCustodian('credential', payload) } } : {}),
    ...(vercelTeam ? { actionId: 'targets-inspect-v1', purposeId: 'deploy.manage', serviceId: 'vercel-account',
      servicePluginId: VERCEL_MACHINE.id, authenticationModeId: 'token' } : railwayRole ? { actionId: 'project-create', purposeId: 'cloud-api', serviceId: 'railway-account',
      servicePluginId: RAILWAY_MACHINE.id, authenticationModeId: 'token' } : {}),
  });
  if (!shared.broker) throw new Error('Missing real custodian Machine');
  if (railwayRole === 'owner') {
    await db.teamMembership.updateMany({ where: { teamId: shared.team.id, accountId: shared.recipient.id }, data: { role: 'owner' } });
  }
  const { id: resourceId } = shared.resource;
  let audienceRevision = shared.resource.revision;
  const setAudience = async (allMembersAllowedRoutes: ['brokered'] | null) => {
    const result = await inTx(tx => setTeamCredentialAudienceInTx(tx, {
      actorAccountId: shared.custodian.id, authentication: shared.input.authentication,
      input: { resourceId, expectedRevision: audienceRevision, allMembersAllowedRoutes,
        groupGrants: [], memberGrants: [], accountGrants: [] },
    }));
    if (result.ok) audienceRevision = result.revision;
    return result;
  };
  if (vercelTeam) {
    const { mutateQualifiedConnectedAccountConfiguration }: typeof import('../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository') =
      await import(server + 'app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository');
    const vercelConfiguration = { values: { teamId: 'team_orders' }, secretRefs: {} };
    const configured = await mutateQualifiedConnectedAccountConfiguration({ accountId: shared.custodian.id,
      target: { kind: 'account', ref: shared.sourceAccount }, expectedCredentialRevision: shared.primary.credentialRevision,
      expectedConfigurationRevision: null, replacementContentEnvelope: encryptedCustodian
        ? await sealAsCustodian('configuration', vercelConfiguration) : { t: 'plain', v: vercelConfiguration } });
    if (configured.status !== 'written') throw new Error(`Fixture Vercel configuration refused: ${configured.status}`);
    const audience = await setAudience(['brokered']);
    if (!audience.ok) throw new Error('Could not share the Vercel connection with the Team');
  }
  const app = createAuthenticatedTestApp({ authentication: 'real' });
  registerTeamCredentialResourceRoutes(app);
  registerQualifiedConnectedAccountCredentialRoutesV4(app); accountRoutes(app); featuresRoutes(app); changesRoutes(app);
  if (vercelTeam) {
    const { registerDeploymentRoutes }: typeof import('../../../../server/sources/app/api/routes/deployments/deploymentRoutes') =
      await import(server + 'app/api/routes/deployments/deploymentRoutes');
    const { projectSourceRoutes }: typeof import('../../../../server/sources/app/api/routes/projects/projectSourceRoutes') =
      await import(server + 'app/api/routes/projects/projectSourceRoutes');
    const { kvRoutes }: typeof import('../../../../server/sources/app/api/routes/kv/kvRoutes') =
      await import(server + 'app/api/routes/kv/kvRoutes');
    registerDeploymentRoutes(app);
    projectSourceRoutes(app);
    kvRoutes(app);
  }
  const githubAccountArtifactId = 'github-account-runtime';
  const pluginPackages = resolve(import.meta.dirname, '../../../../../packages/plugins');
  const githubGitRequests: { path: string; authorization: string | null }[] = [];
  const sourceCloneUrl = 'https://github.com/team/orders.git';
  let sourceRepositoryUrl: string | undefined;
  let publishPortableRelease: ((credentials: Readonly<Record<'recipient' | 'custodian', StoredCredentials>>) => Promise<void>) | undefined;
  if (portable) {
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
    const projectRoot = join(pluginPackages, `deploy-${portable.platform}`);
    const releases = [await buildAuthoredAccountActionRelease({
      manifest: portable.deployment.manifest, artifactId: 'account-runtime', accountArtifactId: crypto.randomUUID(),
      manifestExport: null, activateExport: 'activateAccount', archiveDigestCharacter: 'a',
      source: { manifest: portable.deployment.manifest, projectRoot, entryPath: join(projectRoot, 'src/accountRuntime.ts') },
    })];
    if (privateGithub) {
      const githubRoot = join(pluginPackages, 'scm-github');
      releases.push(await buildAuthoredAccountActionRelease({
        manifest: github.manifest, artifactId: githubAccountArtifactId, accountArtifactId: crypto.randomUUID(),
        manifestExport: null, activateExport: 'activate', archiveDigestCharacter: 'b',
        source: { manifest: github.manifest, projectRoot: githubRoot, entryPath: join(githubRoot, 'src/accountRuntime.ts') },
      }));
    }
    publishPortableRelease = async credentials => {
      for (const [accountId, own] of [[shared.recipient.id, credentials.recipient], [shared.custodian.id, credentials.custodian]] as const) {
        for (const release of releases) {
          await operations.publishRelease({ accountId, input: { facts: release.release, sourceClass: 'registryPackage' } });
          const intent = { desiredVersion: release.release.ref.version, offlineUiHosting: 'enabled', enabled: true, writableCollections: [] };
          const key = { accountId, pluginId: release.pluginId };
          await db.accountPluginIntent.upsert({ where: { accountId_pluginId: key }, update: intent, create: { ...key, ...intent } });
          // The daemon admits the first web slot for the GitHub Account runtime.
          const githubAccountSlot = release.pluginId === github.manifest.id
            ? release.release.uiSlots.find(slot => slot.artifactId === githubAccountArtifactId && slot.platform === 'web' && slot.tier === 'reactNative')
            : undefined;
          if (release.pluginId === github.manifest.id && !githubAccountSlot) throw new Error('Missing GitHub Account execution slot');
          const slots = githubAccountSlot ? [githubAccountSlot] : release.release.uiSlots;
          for (const slot of slots) {
            const artifact = release.hostedArtifacts.find(candidate => candidate.graphArtifactId === slot.artifactId);
            if (!artifact) throw new Error('Missing compiled Account artifact');
            const { header } = artifact.archive;
            const body = encodePluginUiArtifactArchiveBodyV1(artifact.archive.body);
            const stored = own.encryption
              ? await createCredentialedAccountArtifactStore(own).prepareStoredEnvelope({ header, body })
              : { header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
            await operations.publishUiArtifact({ accountId, input: { release: release.release.ref, slot,
              accountArtifactId: crypto.randomUUID(), artifact: stored } });
          }
        }
      }
    };
    railwayProvider.requests.length = 0;
    vercelProvider.requests.length = 0;
    vercelProvider.deployments.length = 0;
    vercelProvider.uploadedFiles.length = 0;
    vercelProvider.servingDeployment = null;
    vercelProvider.expectedCommit = '1234567890123456789012345678901234567890';
    vercelProvider.projectDeleted = false;
    vercelProvider.variables.length = 0;
    railwayProvider.workspaceAvailable = true;
    const realFetch = globalThis.fetch;
    const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const address = new URL(String(url));
      if (privateGithub && address.origin === 'https://github.com') {
        githubGitRequests.push({ path: address.pathname + address.search, authorization: new Headers(init?.headers).get('authorization') });
        return new Response('Authentication required', { status: 401 });
      }
      if (privateGithub && address.origin === 'https://api.github.com') {
        githubGitRequests.push({ path: address.pathname + address.search, authorization: new Headers(init?.headers).get('authorization') });
        return Response.json({ message: 'Not Found' }, { status: 404 });
      }
      if (String(url) === 'https://backboard.railway.com/graphql/v2') return railwayProvider.fetch(init);
      if (vercelTeam && address.origin === 'https://api.vercel.com') return vercelProvider.fetch(String(url), init);
      if (sourceRepositoryUrl && address.href.startsWith(`${sourceCloneUrl}/`)) {
        return realFetch(`${sourceRepositoryUrl}${address.href.slice(sourceCloneUrl.length)}`, init);
      }
      return realFetch(url, init);
    });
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
  const signIn = async (accountId: string, encrypted: typeof encryptedRequester) => {
    const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user',
      ...(encrypted ? { signIn: 'new' } : {}) });
    if (!encrypted) return { token, encryption: null };
    const response = await fetch(`${serverUrl}${ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` },
    });
    return { ...AccountRefreshCredentialResponseV1Schema.parse(await response.json()), encryption: encrypted.cliEncryption };
  };
  const recipientCredentials = await signIn(shared.recipient.id, encryptedRequester);
  const custodianCredentials = await signIn(shared.custodian.id, encryptedCustodian);
  if (publishPortableRelease) await runWithServerHttpBaseUrl(serverUrl, () =>
    publishPortableRelease({ recipient: recipientCredentials, custodian: custodianCredentials }));
  const directory = await mkdtemp(join(tmpdir(), 'two-account-broker-runtime-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  // A computer carries its bundled plugins itself and never opens an encrypted colleague's own plugin release. Their
  // work finds the plugin held here; it has its own folder, because the owner's load of the same file replaces it.
  const colleaguePluginHome = portable && encryptedCustodian && encryptedRequester ? join(directory, 'colleague-plugin') : undefined;
  if (portable && colleaguePluginHome) {
    const { resolveAccountPluginActivationSources } = await import('@/plugins/runtime/accountPluginActivationSource');
    const pluginId = portable.deployment.manifest.id;
    await runWithServerHttpBaseUrl({ serverId: homeId, serverApiUrl: serverUrl }, async () => {
      const held = await resolveAccountPluginActivationSources({ contributes: createResolvedContributionRegistry({}), pluginIds: [pluginId],
        paths: resolvePluginStorePaths({ happyHomeDir: colleaguePluginHome }), credentials: recipientCredentials, serverUrl,
        isCurrent: () => true, resolveBundledActivationSource: () => null });
      await held.sourcesByPluginId.get(pluginId)!.resolveRelativeModule!('account-runtime');
    });
  }
  const source = await startNativeMachineIrohFixture(join(directory, 'requester'));
  const target = await startNativeMachineIrohFixture(join(directory, 'custodian'));
  const identityPath = join(directory, 'requester-installation.json');
  const identity = await readOrCreateInstallationIdentity(identityPath);
  const keys = { publicKey: Buffer.from(readInstallationMlDsa65PublicKey(identity), 'base64url'), secretKey: Buffer.from(identity.privateKey, 'base64url') };
  const installationId = identity.installationId;
  if (portable) {
    const originalInstallationFile = configuration.installationIdentityFile;
    if (!Reflect.set(configuration, 'installationIdentityFile', identityPath)) throw new Error('Could not configure the test installation');
    onTestFinished(() => { Reflect.set(configuration, 'installationIdentityFile', originalInstallationFile); });
  }
  const installationXWingPublicKey = portable
    ? Buffer.from(await readInstallationXWingPublicKey(identity, identityPath), 'base64url')
    : installationXWingPublicKeyFixture(keys.publicKey);
  const custodianIdentityPath = join(directory, 'custodian-installation.json');
  const custodianIdentity = vercelTeam ? await readOrCreateInstallationIdentity(custodianIdentityPath) : null;
  const custodianKeys = custodianIdentity
    ? { publicKey: Buffer.from(readInstallationMlDsa65PublicKey(custodianIdentity), 'base64url'), secretKey: Buffer.from(custodianIdentity.privateKey, 'base64url'),
      ed25519PublicKey: Buffer.from(custodianIdentity.publicKey, 'base64url') }
    : installationKeyPairFixture();
  const custodianInstallationId = custodianIdentity?.installationId ?? crypto.randomUUID();
  const custodianXWingPublicKey = custodianIdentity
    ? Buffer.from(await readInstallationXWingPublicKey(custodianIdentity, custodianIdentityPath), 'base64url')
    : installationXWingPublicKeyFixture(custodianKeys.publicKey);
  const encryptMachine = (account: typeof encryptedRequester, machine: typeof shared.machine,
    installation: Readonly<{ installationId: string; installationMlDsa65PublicKey: Uint8Array; installationXWingPublicKey: Uint8Array }>) => {
    if (!account) return { encryption: null, stored: {} };
    const { contentRoot } = account.cliEncryption;
    const encryption = createMachineDataEncryptionKeyV1({ contentRoot, randomBytes: nacl.randomBytes });
    return { encryption, stored: {
      dataEncryptionKey: Buffer.from(encryption.dataEncryptionKey),
      metadata: createMachineContentCodec({ encryptionMode: 'e2ee', ...encryption })
        .encodeStored(decodePlainMachineStoredContent(machine.metadata)),
      installationKeySelfBindingV1: Buffer.from(sealMachineInstallationKeySelfBindingV1({
        contentRoot, randomBytes: nacl.randomBytes, target: { homeId, accountId: account.id, machineId: machine.id, ...installation },
      }), 'base64'),
    } };
  };
  const { encryption: machineEncryption, stored: encryptedMachine } = encryptMachine(encryptedRequester, shared.machine,
    { installationId, installationMlDsa65PublicKey: keys.publicKey, installationXWingPublicKey });
  const { encryption: custodianMachineEncryption, stored: encryptedCustodianMachine } = encryptMachine(encryptedCustodian, shared.broker,
    { installationId: custodianInstallationId, installationMlDsa65PublicKey: custodianKeys.publicKey, installationXWingPublicKey: custodianXWingPublicKey });
  await db.machine.update({ where: { id: shared.machine.id }, data: { installationId, installationMlDsa65PublicKey: keys.publicKey, installationXWingPublicKey,
    ...encryptedMachine,
    operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: {
      ...(portable ? { externalActionExecutionAuthorization: { protocolVersions: [1] } } : {}),
      irohMachineEndpoint: { protocolVersions: [1], ...source.endpoint },
    } } });
  await db.machine.update({ where: { id: shared.broker.id }, data: { installationId: custodianInstallationId,
    installationPublicKey: custodianKeys.ed25519PublicKey, installationMlDsa65PublicKey: custodianKeys.publicKey, installationXWingPublicKey: custodianXWingPublicKey, ...encryptedCustodianMachine, operationProtocolCapabilitiesRevision: 1,
    operationProtocolCapabilities: {
      ...(vercelTeam ? { externalActionExecutionAuthorization: { protocolVersions: [1] } } : {}),
      providerBrokerIngress: { protocolVersions: [1, 3] }, irohMachineEndpoint: { protocolVersions: [1], ...target.endpoint } } } });
  const requesterSocket = await presence.connect({ baseUrl: serverUrl, accountId: shared.recipient.id,
    machineId: shared.machine.id, installationId, keys });
  const custodianSocket = await presence.connect({ baseUrl: serverUrl, accountId: shared.custodian.id,
    machineId: shared.broker.id, installationId: custodianInstallationId, keys: custodianKeys });
  const signing = resolvePeerMediationGrantSigningConfig(process.env);
  if (!signing.ok) throw new Error('Real Home route signing capability unavailable');
  const trustRoots = [signing.capability];
  let opened: Extract<ProviderBrokerActionOpenResponseV3, { ok: true }> | undefined;
  let activeOpen: ProviderBrokerActionOpenResponseV3 | undefined;
  let homeOpenAttempts = 0;
  let homeAdmissionAttempts = 0;
  let opening: { request: ProviderBrokerActionOpenRequestV3; requestHeaders: Readonly<Record<string, string>> } | undefined;
  const brokerOpens: Array<{ consumer: ProviderBrokerActionOpenRequestV3['consumer']; inputDigest: string; reviewedChild: boolean; outcome: string }> = [];
  const cleanupDiagnostics: Parameters<typeof logger.warnLocalFile>[] = [];
  if (!portable) {
    const cleanupDiagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation((...args) => { cleanupDiagnostics.push(args); });
    onTestFinished(() => { cleanupDiagnostic.mockRestore(); });
  }
  const createTunnel = (accountId: string, machineId: string, runtime: typeof source) =>
    createProviderBrokerMachineCarrierTunnelOpen({ accountId, localMachineId: machineId, runtime, resolveTrustRoots: () => trustRoots });
  const openTunnel = createTunnel(shared.recipient.id, shared.machine.id, source);
  const deploymentSourceHandoff = createTeamCredentialDeploymentSourceHandoff();
  const createBrokerExecute = (token: string, machineId: string, tunnelOpen: typeof openTunnel) =>
    createTeamCredentialBrokerActionPurposeExecutor({ initiatorMachineId: machineId, deploymentSourceHandoff,
      openTunnel: async request => {
        const tunnel = await tunnelOpen(request);
        if (portable) return tunnel;
        return { ...tunnel, close: async () => {
          await tunnel.close();
          throw new Error('injected tunnel cleanup failure');
        } };
      },
      ...(vercelTeam ? { fetchImpl: (url, init) => fetch(url, init) } : {}),
      openBroker: async (request, signal, requestHeaders) => {
        homeOpenAttempts++;
        const result = await openTeamCredentialProviderBroker({ token, serverBaseUrl: serverUrl, request, signal, requestHeaders });
        brokerOpens.push({ consumer: request.consumer, inputDigest: request.inputDigest, reviewedChild: EXTERNAL_ACTION_REVIEWED_CHILD_HEADER in requestHeaders,
          outcome: result.ok ? 'opened' : result.reasonCode });
        if (result.ok && !portable) {
          opened = result;
          opening = { request, requestHeaders };
          activeOpen = await openTeamCredentialProviderBroker({ token, serverBaseUrl: serverUrl, request, signal, requestHeaders });
        }
        return result;
      },
    });
  const brokerExecute = createBrokerExecute(recipientCredentials.token, shared.machine.id, openTunnel);
  const ownerBrokerExecute = vercelTeam ? createBrokerExecute(custodianCredentials.token, shared.broker.id, request =>
    createTunnel(request.brokerOpen.authority.payload.initiator.accountId, shared.broker.id, target)(request)) : undefined;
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
  const readPortablePluginFiles = async (declaredManifest: typeof manifest, folder: string) => {
    const assets = readDeclaredPackageAssetsV1(declaredManifest);
    if (!assets) throw new Error('Invalid authored deployment package assets');
    const files = await Promise.all(assets.map(async ({ path }) => [path, await readFile(join(pluginPackages, folder, path))] as const));
    return { ...Object.fromEntries(files), [requireDaemonEntrypoint(declaredManifest)]: 'export {};' };
  };
  const portablePlugins = portable ? [
    { manifest: portable.deployment.manifest, files: await readPortablePluginFiles(portable.deployment.manifest, `deploy-${portable.platform}`),
      instantiateCommittedModule: () => ({ activate: portable.deployment.activate }) },
    { manifest: portable.machine, files: await readPortablePluginFiles(portable.machine, `machine-${portable.platform}`),
      instantiateCommittedModule: () => ({ activate: portable.activateMachine }) },
    ...(vercelTeam ? [{ manifest: machineServices.manifest, files: await readPortablePluginFiles(machineServices.manifest, 'machine-services'),
      instantiateCommittedModule: () => ({ activate: machineServices.activate }) }] : []),
    ...(privateGithub ? [{ manifest: github.manifest, files: await readPortablePluginFiles(github.manifest, 'scm-github'),
      instantiateCommittedModule: () => github }] : []),
  ] : null;
  const readAgentIsolation: HostAgentIsolationLaunchContext['read'] = () => ({
    enabled: false, status: { kind: 'disabled' }, workspaceRoots: [],
  });
  const createRuntime = async (credentials: typeof recipientCredentials, machineId: string, name: string, requester: boolean) => {
    const executeBrokered = requester ? brokerExecute : ownerBrokerExecute;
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
      ...(executeBrokered ? { executeTeamCredentialBrokerAction: executeBrokered } : {}) });
    const runtime = await runWithServerHttpBaseUrl(serverUrl, () => createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir, controller,
      plugins: portablePlugins ?? [{ manifest, files: { 'daemon.mjs': moduleSource } }],
      resolveContributes: async homeDir => createResolvedContributionRegistry(projectLoadedPluginContributes({
        loadResult: await loadInstalledPlugins({ happyHomeDir: homeDir }), provenance: privateGithub ? 'first_party' : 'external' })),
      ...(privateGithub ? { coldStart: true } : {}),
      runtimeOptions: { connectedAccounts: purposes.owner, actionFormConnectedAccounts: purposes,
        ...(portable ? { resolveCurrentMachineId: () => machineId,
          ...(vercelTeam ? {
            readDaemonRequesterWorkAttribution: () => ({ serverId: homeId, machineId,
              accountId: requester ? shared.recipient.id : shared.custodian.id,
              installationId: requester ? installationId : custodianInstallationId }),
            agentIsolation: { read: readAgentIsolation },
          } : {}),
          deploymentAccountExecution: { credentials, serverUrl, serverId: homeId, serverIdentityId: homeId, machineId,
            connectedAccountPurposes: purposes, isCurrent: async () => true },
          ...(executeBrokered ? { executeTeamCredentialBrokerAction: executeBrokered } : {}),
        } : {}),
        scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() } },
    }));
    onTestFinished(runtime.dispose);
    if (privateGithub) {
      expect(runtime.lease.registry.contributes.scmHostingProviders?.some(entry => entry.pluginId === github.manifest.id),
        JSON.stringify(runtime.lease.registry.pluginDiagnosticsByPluginId[github.manifest.id])).toBe(true);
    }
    return { ...runtime, purposes };
  };
  const recipient = await createRuntime(recipientCredentials, shared.machine.id, 'requester-plugin', true);
  const custodian = await createRuntime(custodianCredentials, shared.broker.id, 'custodian-plugin', false);
  const unreachable = async (): Promise<never> => { throw new Error('V3 must not invoke the unrelated V1 inference port'); };
  const broker = await startDaemonProviderBrokerRuntime({ shareAdmission: encryptedCustodian
    ? recordedShareAdmission([shareEntry({ teamId: shared.team.id, resourceId,
      source: { v: 1, kind: 'connected_account', target: { kind: 'account', account: shared.sourceAccount }, credentialIncarnation: shared.primary.incarnation } })])
    : plainShareAdmission(), machineId: shared.broker.id, resolveTrustRoots: () => trustRoots,
    nowMs: Date.now, createRequestId: crypto.randomUUID, resolveRequestPolicy: unreachable, admitRequest: unreachable,
    authorizeModelCatalog: unreachable,
    sourceOwner: createTeamCredentialBrokerSourceOwner({ machineId: shared.broker.id, custody: { retire: unreachable },
      selectConnectedServicesSourceMember: unreachable, openConnectedServicesSource: unreachable, openProviderConnectionSource: unreachable }),
    actionOperations: { execute: createTeamCredentialBrokerActionExecutor({ purposeBindings: custodian.purposes, deploymentSourceHandoff,
      withRuntime: async (read, request) => await runWithServerHttpBaseUrl(serverUrl, () => withTeamCredentialActionRuntime({
        native: custodian.lease, action: request.action,
        account: { purposeBindings: custodian.purposes, signal: request.signal, accountExecution: { credentials: custodianCredentials,
          serverId: homeId, serverIdentityId: homeId, serverUrl, machineId: shared.broker.id, isCurrent: async () => !request.signal.aborted } },
      }, registry => {
        // Daemon Actions run in the leased native registry, never a composed Account host.
        if (!portable) expect(registry).toBe(custodian.lease.registry);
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
      ...(vercelTeam ? { includeOwnBrokeredTeamShares: true } : {}),
    }));
    if (!catalog.ok) throw new Error('Credential discovery failed');
    return projectConnectedAccountActionFormOptions({ inventory: [], serviceRefs: [shared.sourceAccount.service],
      selectOption: option => option,
      teamResources: catalog.page.resources.map(resource => ({ ...resource,
        displayName: resource.displayName?.content?.t === 'plain' ? resource.displayName.content.v : null,
      })) });
  };
  const setColleagueRole = (role: 'member' | 'admin') => db.teamMembership.update({
    where: { teamId_accountId: { teamId: shared.team.id, accountId: shared.recipient.id } }, data: { role },
  });
  const addOutsideMachineUser = async (machineId: string) => {
    const account = await db.account.create({ data: { encryptionMode: 'plain', publicKey: null } });
    await db.machineGrant.create({ data: { principalKind: 'account', accountId: account.id, accessLevel: 'view',
      createdByAccountId: shared.custodian.id, machineId } });
    return { accountId: account.id, credentials: {
      token: await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' }), encryption: null,
    } };
  };
  const setEnvironmentDeployerMode = (environmentId: string, deployerMode: 'members' | 'managers') =>
    db.deploymentEnvironment.update({ where: { id: environmentId }, data: { deployerMode } });
  // The share sheet's Remove, and its next share of the same connection under the same id.
  const removeVercelConnection = async () => {
    const { deleteTeamCredentialResourceInTx }: typeof import('../../../../server/sources/app/teams/credentials/resourceDelete') =
      await import(server + 'app/teams/credentials/resourceDelete');
    expect(await inTx(tx => deleteTeamCredentialResourceInTx(tx, {
      actorAccountId: shared.custodian.id, authentication: shared.input.authentication, resourceId, expectedRevision: audienceRevision,
    }))).toEqual({ ok: true });
    expect(await db.teamCredentialResource.findUnique({ where: { id: resourceId } })).toBeNull();
  };
  const lendVercelConnectionAgain = async () => {
    if (!vercelTeam || !shared.broker) throw new Error('Missing Vercel broker fixture');
    const { createTeamCredentialResourceInTx }: typeof import('../../../../server/sources/app/teams/credentials/resourceCreate') =
      await import(server + 'app/teams/credentials/resourceCreate');
    const actor = { actorAccountId: shared.custodian.id, authentication: shared.input.authentication };
    const placement = { kind: 'machine' as const, machineId: shared.broker.id };
    const lent = await inTx(tx => createTeamCredentialResourceInTx(tx, {
      ...actor, resourceId, teamId: shared.team.id,
      displayName: { content: { t: 'plain', v: 'Shared cloud' }, recipients: [] },
      source: { v: 1, kind: 'connected_account', target: { kind: 'account', account: shared.sourceAccount },
        credentialIncarnation: shared.primary.incarnation },
      deliveryPolicy: { preferredAllowedModes: ['brokered'] },
      brokerPlacement: placement, sessionUsePolicy: 'personal_allowed', requestPolicy: null,
      allMembersAllowedRoutes: ['brokered'], groupGrants: [], memberGrants: [], usageLimits: [],
    }));
    expect(lent).toMatchObject({ ok: true, resourceId });
    if (lent.ok) audienceRevision = lent.revision;
  };
  const receivedActionIds: string[] = [];
  const operationRuntimes = new Map<string, HostActionOperationRuntime>();
  const registerRequester = async ({ socket, machineId, installationIdentity, keys, credentials, accountId, encryption, runtime, executeBrokered }: Readonly<{
    socket: typeof requesterSocket; machineId: string; installationIdentity: typeof identity; keys: { secretKey: Uint8Array };
    credentials: typeof recipientCredentials; accountId: string; encryption: typeof machineEncryption;
    runtime: typeof recipient; executeBrokered: typeof brokerExecute;
  }>) => {
    const { installationId } = installationIdentity;
    const actionOperations = createHostActionOperationRuntime({
      serverId: homeId, machineId, custodyBinding: { serverId: homeId, installationId },
      resolveAccountId: async () => accountId,
    });
    operationRuntimes.set(machineId, actionOperations);
    const requesterOperationContext = createRequesterAccountOperationContext({
      machineId, custodianAccountId: accountId, installationIdentity,
    });
    const filesystem = createFilesystemEffectAdmission({
      ...(vercelTeam ? { readAgentIsolation } : {}),
      resolveHomeServerIdentityId: async () => homeId,
      resolveHostIdentity: async () => ({ machineId, installationId, custodianAccountId: accountId }),
    });
    const createExecutor = (credentials: Parameters<typeof createCliActionExecutorFromCredentials>[0]['credentials'], happyHomeDir?: string) => {
      const acquirePluginRuntimeRegistryLease = () => runtime.controller.acquireRuntimeRegistry({
        resolveRuntimeRegistry: async () => runtime.registry,
      });
      const invokeContributedAction = createDaemonExternalActionContributedInvoker({
        acquireRuntimeRegistryLease: acquirePluginRuntimeRegistryLease,
      });
      const host = {
        credentials, installedCredentials, machineId, serverId: homeId, serverHttpBaseUrl: serverUrl,
        acquirePluginRuntimeRegistryLease,
        resolveRequesterIdentity: async (context: Parameters<NonNullable<typeof filesystem.resolveActionRequester>>[0]) => {
          const requester = await filesystem.resolveActionRequester!(context);
          try { return { ...requester.identity, canExecuteWorkspaceOnDaemon: requester.canExecuteWorkspaceOnDaemon }; }
          finally { await requester.dispose(); }
        },
      };
      const executeSourceReadAction: ExecuteScmSourceReadAction = (action, input, context) =>
        executeScmSourceReadForRequester(executor, action, input, context);
      const executor = createCliActionExecutorFromCredentials({
        credentials,
        ...(happyHomeDir ? { happyHomeDir } : {}),
        ...(vercelTeam ? createRequesterBoundDeploymentActionDeps({
          ...host, executeSourceReadAction, runtime: createOwnServerDeploymentRuntimeForHost(host),
        }) : {}),
        ...(vercelTeam ? { runActionOperation: (request: Parameters<typeof actionOperations.runActionOperation>[0]) => {
          const requester = readRequesterAccountActionContext(request.context.externalActionExecutionAuthorization);
          return actionOperations.runActionOperation({ ...request, context: requester ? {
            ...request.context, ...requesterOperationContext({
              getMachineEncryptionMode: () => encryption ? 'e2ee' : 'plain',
            }, requester, request.context.signal),
          } : request.context });
        } } : {}),
        accountPluginActions: true, pluginActionExecutionOwner: 'current_process',
        machineId, serverId: homeId, serverIdentityId: homeId, serverApiUrl: serverUrl,
        externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: keys.secretKey,
        executeTeamCredentialBrokerAction: executeBrokered,
        invokeContributedAction: request => invokeContributedAction(request),
      });
      return executor;
    };
    const installedCredentials = { ...credentials, credentialProvenance: 'stored_session' } as const;
    const executor = createExecutor(installedCredentials);
    const resolveAuthenticatedAccountId = async (signal?: AbortSignal) =>
      (await fetchAccountProfile({ token: installedCredentials.token, projection: 'self', signal })).id;
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId,
      ...(encryption ? { encryptionMode: 'e2ee', ...encryption } : { encryptionMode: 'plain' }),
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
      receivingCustody: createInstalledAccountActionCustody(installedCredentials, accountId),
      resolveEncryption: async () => {
        const own = projectInstalledAccountEncryption(installedCredentials);
        return own && { ...own, serverIdentityId: homeId, resolveAuthenticatedOwnAccountId: resolveAuthenticatedAccountId };
      },
      isFinalShutdown: () => !socket.connected, externalActionMachineRequestPrivateKey: keys.secretKey,
      verifyExecutionAuthorization: args => verifyExternalActionExecutionAuthorizationCurrent({
        ...args, privateKey: keys.secretKey, installationId, serverHttpBaseUrl: serverUrl,
      }),
      prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({
        ...request, purpose: request.purpose ?? { kind: 'external_action' },
        machineId, serverId: homeId, serverHttpBaseUrl: serverUrl, ownCredentials: installedCredentials,
        resolveCurrentMachineExecutionOriginContext: async () => socket.connected ? { machineId, serverIdentityId: homeId } : null,
        resolveAuthenticatedOwnAccountId: resolveAuthenticatedAccountId,
        createExecutor: admitted => createExecutor(admitted.credentials,
          readAccountIdFromToken(admitted.credentials.token) === shared.recipient.id ? colleaguePluginHome : undefined),
      }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: installedCredentials, serverApiUrl: serverUrl }),
      executor,
    });
    const method = `${machineId}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
    socket.on(SOCKET_RPC_EVENTS.REQUEST, async (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
      if (packet.method !== method) return;
      const observed = ExternalActionDaemonDispatchRequestSchema.safeParse(packet.params);
      if (observed.success) receivedActionIds.push(observed.data.actionId);
      const originalIdentityPath = configuration.installationIdentityFile;
      const receivingIdentityPath = machineId === shared.machine.id ? identityPath : custodianIdentityPath;
      if (!Reflect.set(configuration, 'installationIdentityFile', receivingIdentityPath)) throw new Error('Could not configure the receiving installation');
      try {
        await runWithServerHttpBaseUrl(serverUrl, () => rpc.handleRequest(packet, acknowledge, 'authenticated_home_socket'));
      } finally {
        Reflect.set(configuration, 'installationIdentityFile', originalIdentityPath);
      }
    });
    const registered = once(socket, SOCKET_RPC_EVENTS.REGISTERED);
    socket.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
    await registered;
  };
  if (portable) await registerRequester({ socket: requesterSocket, machineId: shared.machine.id, installationIdentity: identity, keys,
    credentials: recipientCredentials, accountId: shared.recipient.id, encryption: machineEncryption, runtime: recipient, executeBrokered: brokerExecute });
  if (ownerBrokerExecute && custodianIdentity) await registerRequester({ socket: custodianSocket, machineId: shared.broker.id, installationIdentity: custodianIdentity,
    keys: custodianKeys, credentials: custodianCredentials, accountId: shared.custodian.id, encryption: custodianMachineEncryption, runtime: custodian,
    executeBrokered: ownerBrokerExecute });
  /** The public repository that a saved branch is read from; the fixture Git host answers over the real network. */
  const openSourceRepository = async () => {
    const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
    const { createAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
    const scm = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
    onTestFinished(scm.dispose);
    const forge = await startGitSmartHttpFixture({ branch: 'main' });
    onTestFinished(() => forge.close());
    sourceRepositoryUrl = forge.url;
    const { execFileSync } = await import('node:child_process');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: forge.sourceRepositoryPath, encoding: 'utf8' }).trim();
    return { forge, head: () => git('rev-parse', 'HEAD'), async pushCommit() {
      await writeFile(join(forge.sourceRepositoryPath, 'index.html'), `${crypto.randomUUID()}\n`);
      git('add', '.'); git('-c', 'user.name=Source Fixture', '-c', 'user.email=source@example.test', 'commit', '--quiet', '-m', 'Next commit');
      git('push', '--quiet', forge.bareRepositoryPath, 'HEAD:main');
      return git('rev-parse', 'HEAD');
    } };
  };
  const createSavedEnvironment = async (controllerMachineId: string, deployerMode: 'managers' | 'members' = 'managers', folder = false,
    machineAccess: 'view' | 'admin' | 'existing' = folder ? 'view' : 'admin') => {
    // A detached deployment still runs on the controller after the socket call returns.
    const controllerIdentityPath = controllerMachineId === shared.broker.id ? custodianIdentityPath : identityPath;
    if (!Reflect.set(configuration, 'installationIdentityFile', controllerIdentityPath)) throw new Error('Could not configure the deployment controller');
    const { createProjectSourceInTx }: typeof import('../../../../server/sources/app/projects/sources/projectSourceService') =
      await import(server + 'app/projects/sources/projectSourceService');
    const { createArtifact }: typeof import('../../../../server/sources/app/artifacts/artifactWriteService') =
      await import(server + 'app/artifacts/artifactWriteService');
    const { createDeploymentEnvironmentInTx }: typeof import('../../../../server/sources/app/deployments/deploymentEnvironmentService') =
      await import(server + 'app/deployments/deploymentEnvironmentService');
    const owner = shared.custodian.id;
    const workspaceId = crypto.randomUUID();
    if (folder) {
      const { seedTestServerProfile, removeTestServerProfile } = await import('@/testkit/serverProfiles');
      const profile = await seedTestServerProfile({ id: homeId, homeId, serverUrl });
      onTestFinished(() => removeTestServerProfile(profile));
      const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
      const { createAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
      const scm = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
      onTestFinished(scm.dispose);
      const { createProjectAccountSnapshotMutation } = await import('@/workspaces/projectAccountRows');
      for (const [requester, credentials] of [['owner', custodianCredentials], ['colleague', recipientCredentials]] as const) {
        const requesterWorkspaceId = requester === 'owner' ? workspaceId : crypto.randomUUID();
        const rootPath = join(directory, `orders-${requester}`);
        await mkdir(rootPath);
        await writeFile(join(rootPath, 'index.html'), `${requester} folder bytes\n`);
        const updated = await runWithServerHttpBaseUrl(serverUrl, () => createProjectAccountSnapshotMutation({ credentials, serverId: homeId })(snapshot => ({
          ...snapshot, workspaceRefs: [...snapshot.workspaceRefs, { id: requesterWorkspaceId,
            serverId: homeId, machineId: controllerMachineId,
            rootPath, createdAtMs: Date.now() }],
        })));
        expect(updated.status).toBe('applied');
      }
    }
    const source = await inTx(tx => createProjectSourceInTx(tx, owner, {
      serverId: homeId, requestKey: crypto.randomUUID(), name: 'Orders', audience: [],
      owner: { kind: 'team', teamId: shared.team.id },
      ...(!folder ? { repository: { provider: {
        id: privateGithub ? github.GITHUB_SCM_HOSTING_PROVIDER_ID : 'github',
        kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com',
      },
        repository: { nameWithOwner: 'team/orders', cloneUrl: sourceCloneUrl }, protocol: 'https' } } : {}),
    }, shared.input.authentication));
    if (!source.ok) throw new Error(`Fixture Project Source refused: ${source.error}`);
    const kind = 'deployment-environment.v1';
    const content = { name: 'Orders', retainPreviousDeployments: 1,
      definition: folder ? { kind: 'folder', workspaceId } : { kind: 'repository', ref: 'main' }, bindings: [] };
    const preparedEnvironmentId = crypto.randomUUID();
    const sealed = encryptedCustodian ? await runWithServerHttpBaseUrl(serverUrl, () => createDeploymentArtifactForHost({
      artifacts: createCredentialedAccountArtifactStore(custodianCredentials, { serverIdentityId: homeId }),
      owner: source.source.owner, projectSourceId: source.source.id, environmentId: preparedEnvironmentId, publication: 'create',
      assertCurrent: async () => {}, content: { artifactId: crypto.randomUUID(), header: { kind, title: 'Orders' }, body: JSON.stringify(content) },
    })) : null;
    const artifact = sealed ? { ok: true as const, artifact: { id: sealed.artifactId } } : await createArtifact({ actorUserId: owner, artifactId: crypto.randomUUID(), kind: `v1:other:${kind}`,
      header: decodeBase64(encodePlainArtifactStoredContent({ kind, title: 'Orders' })),
      body: decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content) })),
      dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
    if (!artifact.ok) throw new Error(`Fixture Environment artifact refused: ${artifact.error}`);
    if (!sealed) await db.artifactGrant.create({ data: { principalKind: 'team', teamId: shared.team.id, accessLevel: 'admin',
      createdByAccountId: owner, artifactId: artifact.artifact.id } });
    if (machineAccess !== 'existing') await db.machineGrant.create({ data: {
      principalKind: 'team', teamId: shared.team.id, accessLevel: machineAccess, createdByAccountId: owner, machineId: controllerMachineId,
    } });
    if (machineAccess !== 'existing' && encryptedRequester && custodianMachineEncryption && controllerMachineId === shared.broker.id) {
      // What the owner's device adds when it shares an encrypted computer.
      const { sealResourceRecipientEnvelopeFixture }: typeof import('../../../../server/sources/testkit/accountEncryption') =
        await import(server + 'testkit/accountEncryption');
      const envelope = await sealResourceRecipientEnvelopeFixture(shared.recipient.id, 'machine', custodianMachineEncryption.encryptionKey);
      await db.machineKeyEnvelope.create({ data: { machineId: controllerMachineId, recipientAccountId: shared.recipient.id,
        encryptedDataKey: Uint8Array.from(decodeBase64(envelope.encryptedDataKey)),
        machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(custodianMachineEncryption.dataEncryptionKey),
        recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } });
    }
    const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, owner, {
      serverId: homeId, projectSourceId: source.source.id, requestKey: crypto.randomUUID(), protection: 'nonProduction',
      purpose: 'standard', deployerMode, controllerMachineId, ...(sealed ? { preparedEnvironmentId } : {}),
      contentArtifactId: artifact.artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1,
    }, shared.input.authentication));
    if (!environment.ok) throw new Error(`Fixture Environment refused: ${environment.error}`);
    return environment;
  };
  return { app, serverUrl, homeId, shared, recipientCredentials, installationId, keys, manifest, recipient, custodian,
    custodianCredentials, createSavedEnvironment, openSourceRepository, githubGitRequests, brokerOpens, brokerProvider, railwayProvider, vercelProvider, cleanupDiagnostics, openTunnel, listOptions, setColleagueRole, addOutsideMachineUser, setEnvironmentDeployerMode, removeVercelConnection, lendVercelConnectionAgain, receivedActionIds,
    revokeAudience: () => setAudience(null), lendAudience: () => setAudience(['brokered']),
    setWorkspaceAvailable(available: boolean) { railwayProvider.workspaceAvailable = available; },
    waitForOperation(accountId: string, machineId: string, operationId: string, signal: AbortSignal) {
      const runtime = operationRuntimes.get(machineId);
      if (!runtime) throw new Error('Missing fixture action-operation runtime');
      return runtime.runner.waitForTerminal({ accountId, machineId }, operationId, signal);
    },
    get directMaterialReads() { return directMaterialReads; },
    get homeRefusals() { return homeRefusals; },
    get homeOpenAttempts() { return homeOpenAttempts; },
    get homeAdmissionAttempts() { return homeAdmissionAttempts; },
    get opened() { return opened; },
    get activeOpen() { return activeOpen; },
    get opening() { return opening; },
  };
}
