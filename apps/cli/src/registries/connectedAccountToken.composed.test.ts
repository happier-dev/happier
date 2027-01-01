import { installationRecipientFixture, installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { join } from 'node:path';
import axios from 'axios';
import nacl from 'tweetnacl';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { beforeEach, afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { accountSettingsParse, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, sealQualifiedConnectedAccountContentEnvelope,
  PluginConnectedAccountDescriptorContributionV2Schema, ScmHostingProviderContributionSchema,
  type QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol';
import { GITHUB_SCM_HOSTING_PROVIDER_ID, PLUGIN_MANIFEST, githubHostingProviderAdapter } from '@happier-dev/plugins-scm-github';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { configuration } from '@/configuration';
import { readRegistryConnectedAccountTokenV1, readRegistryHostingTokenV1 } from './connectedAccountToken';
import { createRegistryHttpV1 } from './registryHttp';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { STORE_ADOPT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { freezeWorkBoardForStoreV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, COMMUNITY_INDEX_HTTP_PATH_V1, StoreAdoptResultV1Schema } from '@happier-dev/protocol/registries';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema, ExternalActionServerPrincipalV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { computeGitBlobShaV1, computeGitTreeShaV1, RegistryFetchResponseV1Schema } from '@happier-dev/protocol/registries';
import { registerMachineRegistriesRpcHandlers } from '@/api/machine/rpcHandlers.registries';
import { authorizeMachineRpcRequest, type MachineRpcAdmissionBoundary } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { admitRequesterAccountActionContext, prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { encodeStoredCredentials } from '@/persistence';
import * as installationStore from '@/daemon/identity/store';
import { registerExternalActionRoutes } from '../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { artifactsRoutes } from '../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { registerCommunityIndexRoutes } from '../../../server/sources/app/api/routes/communityIndex/registerCommunityIndexRoutes';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createCliRegistryHostV1 } from './createCliRegistryHost';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { createDaemonSessionAccountActionAuthorizationPreparer } from '@/daemon/startup/createDaemonSessionAccountActionAuthorizationPreparer';
import { admitRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { materializeGithubCredential } from '../../../../packages/plugins/scm-github/src/auth/credentialMaterialization';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as gh from '@happier-dev/cli-common/agents/gh';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../server/sources/testkit/lightSqliteHarness';
import { db } from '../../../server/sources/storage/db';
import { inTx } from '../../../server/sources/storage/inTx';
import { resolveMachineAdmission, setMachineAccessGrantInTx } from '../../../server/sources/app/machines/machineAccess';
import { makeShareEligibleForTest } from '../../../server/sources/testkit/shareEligibility.testkit';
import { auth } from '../../../server/sources/app/auth/auth';
import { enableAuthentication } from '../../../server/sources/app/api/utils/enableAuthentication';
import { registerAccountEncryptionRoutes } from '../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { accessKeysRoutes } from '../../../server/sources/app/api/routes/accessKeys/accessKeysRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { mutateQualifiedConnectedServiceCredential } from '../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

it('checks GitHub with the selected Account credential and leaves an unbound inventory anonymous', async () => {
  const service = { pluginId: PLUGIN_MANIFEST.id, localId: 'github-account' };
  const account = { service, accountId: 'selected-github' };
  let bindings: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [{
    purpose: { consumer: { pluginId: PLUGIN_MANIFEST.id, localId: 'github' }, purpose: 'authentication' },
    target: { kind: 'account', account },
  }] };
  const materializations: string[] = [];
  const owner = createConnectedAccountPurposeBindingOwner({
    // Persistence and credential acquisition are the system boundaries. Selection,
    // purpose authorization, forge routing, and HTTP admission stay real.
    store: { read: async () => bindings, update: async () => { throw new Error('Read cannot change defaults'); },
      subscribe: () => ({ dispose() {} }) },
    selectTarget: async () => { throw new Error('Read cannot select an Account'); },
    resolveTarget: async () => ({ displayName: 'Selected GitHub', account }),
    assertTargetAccountMaterializable: async () => undefined,
    projectTargetAccounts: async () => ({ status: 'complete', accounts: [{ account,
      displayName: 'Selected GitHub', state: 'connected', connectedAccountOrigins: ['https://github.com'],
      connectedAccountBases: ['https://github.com'] }] }),
    materializeAccount: async input => {
      expect(input.account).toEqual(account);
      if (input.request.kind !== 'httpHeaders') throw new Error('Expected HTTP credential request');
      materializations.push(input.request.origin);
      const unavailable = async (): Promise<never> => { throw new Error('Materialization cannot contact the provider'); };
      return materializeGithubCredential(input.request, { account,
        configuration: { target: { kind: 'account', account, modeId: 'native-import' }, revision: 'fixture',
          values: {}, getSecret: async () => null },
        credentials: { get: async key => key === 'token' ? 'connected-fixture' : null },
        signal: new AbortController().signal, invokedAtMs: 0, surface: 'cli',
        plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
        contribution: { id: service.localId, qualifiedId: `${service.pluginId}/${service.localId}` },
        services: { http: { request: unavailable, requestStream: unavailable, prepareRead: unavailable, openWebSocket: unavailable } } });
    },
    materializeNative: async () => { throw new Error('An explicit Account must take precedence over native login'); },
  });
  const registry: Parameters<typeof readRegistryHostingTokenV1>[0]['registry'] = {
    contributes: {
      scmHostingProviders: [{ id: 'github', provenance: 'external', source: { kind: 'path' }, pluginId: PLUGIN_MANIFEST.id,
        definition: ScmHostingProviderContributionSchema.parse(PLUGIN_MANIFEST.contributes.scmHostingProviders![0]) }],
      connectedAccountDescriptors: [{ provenance: 'external', source: { kind: 'path' }, pluginId: PLUGIN_MANIFEST.id,
        definition: PluginConnectedAccountDescriptorContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.connectedAccountDescriptors![0]) }],
    },
    scmHostingProvidersById: new Map([[GITHUB_SCM_HOSTING_PROVIDER_ID, { pluginId: PLUGIN_MANIFEST.id,
      occurrenceId: 'registry-auth-fixture', registration: { id: 'github', adapter: { routing: githubHostingProviderAdapter } } }]]),
    resolveConnectedAccountPurposeBindingOwner: () => owner,
  };
  const source = { id: 'linked', title: 'Linked', format: 'git' as const, kinds: ['skill' as const],
    url: 'https://github.com/anthropics/skills', enabled: true, addedAt: 0 };
  const observed: (string | null)[] = [];
  let allowNativeAccountCredentials = true;
  const http = createRegistryHttpV1({ resolveToken: selected => readRegistryHostingTokenV1({ registry, source: selected, allowNativeAccountCredentials }),
    fetch: async (_url, init) => { observed.push(new Headers(init?.headers).get('authorization')); return Response.json({ sha: 'current' }); } });
  await expect(http.getJson('https://api.github.com/repos/anthropics/skills/commits/main', { source }))
    .resolves.toMatchObject({ ok: true, value: { sha: 'current' } });
  expect(observed).toEqual(['Bearer connected-fixture']);
  expect(materializations).toEqual(['https://api.github.com']);
  bindings = { v: 1, bindings: [] };
  allowNativeAccountCredentials = false;
  await http.getJson('https://api.github.com/repos/anthropics/skills/commits/main', { source });
  expect(observed).toEqual(['Bearer connected-fixture', null]);
  expect(materializations).toHaveLength(1);
});

describe('registry native GitHub credentials after Machine admission', () => {
  let database: LightSqliteHarness;
  const homeApp = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as Parameters<typeof enableAuthentication>[0];
  let home: string;
  const sessionPublishers = new Map<string, { accountId: string; machineId: string }>();
  const serverIdentityId = 'srv_registry_custody';
  const sessionActionMintPath = bindExternalActionExecutionAuthorizationHttpPathV1('registries.items.list');
  const sessionActionMintStatuses: number[] = [];
  let plugins: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-registry-native-admission-', initAuth: true, initEncrypt: true, env: { HAPPIER_SERVER_IDENTITY_ID: serverIdentityId,
      AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' } });
    homeApp.setValidatorCompiler(validatorCompiler);
    homeApp.setSerializerCompiler(serializerCompiler);
    enableAuthentication(homeApp);
    registerAccountEncryptionRoutes(homeApp);
    accessKeysRoutes(homeApp);
    homeApp.resolveCurrentSessionMachine = async ({ accountId, sessionId }) => {
      const publisher = sessionPublishers.get(sessionId);
      return publisher?.accountId === accountId ? publisher.machineId : null;
    };
    homeApp.addHook('onResponse', async (request, reply) => {
      if (request.method === 'POST' && request.url === sessionActionMintPath) {
        sessionActionMintStatuses.push(reply.statusCode);
      }
    });
    registerExternalActionRoutes(homeApp);
    registerCommunityIndexRoutes(homeApp);
    artifactsRoutes(homeApp);
    registerQualifiedConnectedAccountCredentialRoutesV4(homeApp);
    home = await homeApp.listen({ host: '127.0.0.1', port: 0 });
    plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [PLUGIN_MANIFEST.id] } });
  }, 120_000);
  afterAll(async () => { await plugins?.dispose(); await homeApp.close(); await database?.close(); });
  afterEach(() => { sessionPublishers.clear(); sessionActionMintStatuses.length = 0; resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it.each(['custodian', 'custodian-missing-role', 'manage', 'manage-connected', 'manage-files', 'manage-store-board', 'manage-agent', 'manage-public', 'manage-public-requester', 'manage-raw-private', 'use',
    'missing-role', 'missing-admission', 'foreign-token', 'no-login', 'invalid-selection'] as const)(
    'uses the admitted %s identity through the real requester purpose runtime', async scenario => {
      const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
      const requester = scenario === 'custodian' || scenario === 'custodian-missing-role' || scenario === 'no-login' || scenario === 'invalid-selection'
        ? owner : await db.account.create({ data: { encryptionMode: 'plain' } });
      const installation = installationKeyPairFixture();
      const readsFiles = scenario === 'manage-files';
      const copiesBoard = scenario === 'manage-store-board';
      const hasConnectedAccount = scenario === 'manage-connected' || readsFiles;
      const machine = await db.machine.create({ data: { id: `registry-${owner.id}`, accountId: owner.id, installationId: 'registry-installation', installationPublicKey: new Uint8Array(installation.ed25519PublicKey), installationMlDsa65PublicKey: new Uint8Array(installation.publicKey), installationXWingPublicKey: installationXWingPublicKeyFixture(new Uint8Array(installation.publicKey)), active: true,
        metadata: encodePlainMachineStoredContent({ host: 'registry-host', platform: 'linux', happyCliVersion: 'test',
          homeDir: plugins.happyHomeDir, happyHomeDir: plugins.happyHomeDir }),
        daemonState: encodePlainMachineStoredContent({ status: 'running' }),
        dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
      if (requester.id !== owner.id) {
        await makeShareEligibleForTest(owner.id, requester.id);
        expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
          principal: { kind: 'account', accountId: requester.id }, level: scenario === 'use' ? 'view' : 'admin' })))
          .toMatchObject({ kind: 'saved' });
      }
      const admission = await resolveMachineAdmission({ actorAccountId: requester.id, machineId: machine.id,
        rpcMethod: RPC_METHODS.DAEMON_REGISTRIES_FETCH });
      expect(admission).toMatchObject({ kind: 'admitted', role: scenario === 'use' ? 'use' : 'manage' });
      if (admission.kind !== 'admitted') throw new Error('Expected real Machine admission');
      const tokenAccountId = scenario === 'foreign-token' ? owner.id : requester.id;
      const agent = scenario === 'manage-agent' ? await db.session.create({ data: {
        accountId: requester.id, tag: 'registry-agent',
        metadata: JSON.stringify({ machineId: machine.id, flavor: 'claude', path: '/repo' }),
        encryptionMode: 'plain', metadataLayoutVersion: 0, active: true,
      } }) : null;
      if (agent) {
        await db.accessKey.create({ data: { accountId: requester.id, machineId: machine.id, sessionId: agent.id, data: 'session-source' } });
        sessionPublishers.set(agent.id, { accountId: requester.id, machineId: machine.id });
      }
      const tokenOptions = agent
        ? { kind: 'terminal', authority: 'account_automation', signIn: 'new' } as const
        : { kind: 'account', authority: 'present_user', signIn: 'new' } as const;
      const credentials = { token: await auth.createToken(tokenAccountId, undefined, tokenOptions), encryption: null };
      const selectedAccount = { service: { pluginId: PLUGIN_MANIFEST.id, localId: 'github-account' }, accountId: 'requester-private' };
      if (hasConnectedAccount) {
        expect(await mutateQualifiedConnectedServiceCredential({ accountId: requester.id, ref: selectedAccount,
          expectedCredentialRevision: null, authenticationModeId: 'fine-grained-pat',
          content: sealQualifiedConnectedAccountContentEnvelope({
            kind: 'credential', accountMode: 'plain',
            payload: { v: 1, values: { token: 'github_pat_requester-fixture' } },
            randomBytes: length => new Uint8Array(length),
          }),
          metadata: { displayName: 'Requester GitHub', scopes: [] },
        })).toMatchObject({ status: 'written' });
      }
      const purposeCatalog = { status: 'ready' as const, revision: 1, record: { key: 'purposes' as const, value: { v: 1 as const,
        bindings: scenario === 'invalid-selection' ? [{
          purpose: { consumer: { pluginId: PLUGIN_MANIFEST.id, localId: 'github' }, purpose: 'authentication' },
          target: { kind: 'account' as const, account: { service: { pluginId: 'com.acme.other', localId: 'account' }, accountId: 'unrelated' } },
        }] : hasConnectedAccount ? [{
          purpose: { consumer: { pluginId: PLUGIN_MANIFEST.id, localId: 'github' }, purpose: 'authentication' },
          target: { kind: 'account' as const, account: selectedAccount },
        }] : [] } } };
      const snapshotFor = (own: typeof credentials) => ({
        source: 'network' as const, scopeKey: runWithServerHttpBaseUrl(home, () => resolveAccountSettingsScopeKey(own)),
        settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      });
      const custodianCredentials = { token: await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }), encryption: null };
      const native = vi.spyOn(gh, 'resolveGhNativeToken').mockResolvedValue(scenario === 'no-login'
        ? { ok: false, reason: 'unavailable', remediation: 'sign in with gh CLI' }
        : { ok: true, token: 'native-registry-fixture' });
      const delaysHomeFeatures = scenario === 'manage-public-requester';
      const isPublic = scenario === 'manage-public' || delaysHomeFeatures;
      const homeFeatureReadStarted = Promise.withResolvers<'home feature request'>();
      const releaseHomeFeatures = Promise.withResolvers<void>();
      const repository = isPublic ? 'public-skills' : 'private-skills';
      const source = { id: 'native', title: 'Native', format: 'git' as const, kinds: ['skill' as const],
        url: `https://github.com/acme/${repository}`, enabled: true, addedAt: 0 };
      const expectedAuth = isPublic || scenario === 'manage-raw-private' || scenario === 'manage' || agent ? null
        : hasConnectedAccount ? 'Bearer github_pat_requester-fixture' : 'Bearer native-registry-fixture';
      const markdown = '---\nname: example\ndescription: Requester-only skill\n---\nUse requester files.\n';
      const fileBytes = new TextEncoder().encode(markdown);
      const blobSha = computeGitBlobShaV1(fileBytes);
      const treeSha = computeGitTreeShaV1([{ path: 'SKILL.md', unixMode: 0o644, bytes: fileBytes }]);
      const forgeAuthorization: (string | null)[] = [];
      // This Home answers its features differently per scenario.
      (await import('@/features/serverFeaturesClient')).resetServerFeaturesClientForTests();
      const homeFetch = globalThis.fetch;
      const catalogOrigin = 'https://store-copy.example.test';
      const catalogSource = { id: 'public-store', title: 'Public Store', format: 'happier-catalog' as const,
        kinds: ['board' as const], url: `${catalogOrigin}${COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1}`, enabled: true, addedAt: 0 };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, options) => {
        const target = new URL(String(url));
        const authorization = new Headers(options?.headers).get('authorization');
        if (target.href === `${home}/v1/features/authenticated`) {
          expect(authorization).toBe(`Bearer ${credentials.token}`);
          homeFeatureReadStarted.resolve('home feature request');
          if (delaysHomeFeatures) await releaseHomeFeatures.promise;
          return Response.json({ features: {}, capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } } });
        }
        if (copiesBoard && target.href === `${home}/v1/features`) {
          return Response.json({ features: { communityIndex: { enabled: true } },
            capabilities: { server: { canonicalServerUrl: catalogOrigin } } });
        }
        if (target.origin === home) return homeFetch(url, options);
        if (copiesBoard && target.origin === catalogOrigin) {
          return homeFetch(new URL(`${target.pathname}${target.search}`, home), options);
        }
        expect(target.origin).toBe('https://api.github.com');
        expect(target.pathname).toMatch(`/repos/acme/${repository}/`);
        forgeAuthorization.push(authorization);
        if (!isPublic && !authorization) return new Response(null, { status: 404 });
        if (readsFiles && target.pathname.includes('/contents/')) {
          expect(new Headers(options?.headers).get('accept')).toBe('application/vnd.github.raw+json');
          expect(target.searchParams.get('ref')).toBe('1'.repeat(40));
          return new Response(markdown);
        }
        return Response.json(target.pathname.includes('/commits/') ? { sha: '1'.repeat(40) } : {
          sha: 'tree', tree: [
            { path: 'example', type: 'tree', mode: '040000', sha: treeSha },
            { path: 'example/SKILL.md', type: 'blob', mode: '100644', sha: blobSha, size: fileBytes.length },
          ],
        });
      }));
      const sourceRecord = { key: 'registry-sources' as const, value: { v: 2 as const, sources: copiesBoard ? [catalogSource] : [source], disabledSourceIds: [] } };
      setActiveAccountSettingsSnapshot({ ...snapshotFor(custodianCredentials),
        promptLibraryCatalog: { status: 'ready', rows: readsFiles || copiesBoard || agent ? [] : [{ revision: 1, record: sourceRecord }], tombstones: [], diagnostics: [] },
        connectedPurposeCatalog: { ...purposeCatalog, record: { ...purposeCatalog.record, value: { v: 1, bindings: [] } } },
      });
      const http = axios.get.bind(axios);
      vi.spyOn(axios, 'get').mockImplementation(async (url, opts) => {
        const path = new URL(String(url)).pathname;
        const requestToken = new Headers(opts?.headers as HeadersInit).get('authorization');
        if (path === '/v1/account/profile') return { status: 200, data: {
          id: requestToken === `Bearer ${custodianCredentials.token}` ? owner.id : requester.id,
        } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (agent && path === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: Number(opts?.params?.after ?? 0) } };
        if (path === '/v2/account/settings') {
          const approvalWaivedSurfaces = requestToken !== `Bearer ${credentials.token}` ? {} : copiesBoard
            ? { [STORE_ADOPT_ACTION_ID_V1]: ['ui'] } : readsFiles ? { 'skills.install': ['ui'] } : agent ? { 'registries.items.list': ['agent'] } : {};
          return { status: 200, data: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces },
          } }, version: 1 } };
        }
        if (agent && path === `/v2/sessions/${agent.id}`) {
          expect(requestToken).toBe(`Bearer ${credentials.token}`);
          return { status: 200, data: { session: {
            ...createSessionNotificationContextFixture(agent.id), ownerAccountId: requester.id, machineId: machine.id,
            active: agent.active, encryptionMode: 'plain', metadata: agent.metadata,
            metadataLayoutVersion: agent.metadataLayoutVersion,
          } } };
        }
        if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(url), []) };
        if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
        if ((readsFiles || copiesBoard || agent) && path.startsWith('/v1/account/entity-rows/prompt-library')) {
          expect(requestToken).toBe(`Bearer ${credentials.token}`);
        }
        if (path === '/v1/account/entity-rows/prompt-library') return { status: 200, data: { status: 'listed', rows: [
          { key: sourceRecord.key, revision: 1, content: { t: 'plain', v: sourceRecord } },
        ] } };
        if (path === '/v1/account/entity-rows/prompt-library/registry-sources') return { status: 200,
          data: { status: 'present', revision: 1, content: { t: 'plain', v: sourceRecord } } };
        if (path === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: {
          status: 'present', revision: 1, content: sealConnectedAccountCatalogContentV1({ mode: 'plain', material: null,
            writePolicy: admitAccountWritePolicy({ mode: 'plain' }), record: purposeCatalog.record }),
        } };
        if (path.startsWith('/v1/account/entity-rows/')) return { status: 200, data: { status: 'absent' } };
        return http(url, opts);
      });
      const machineAdmission = { actorAccountId: admission.actorAccountId, custodianAccountId: admission.custodianAccountId,
        machineId: machine.id, installationId: 'registry-installation', role: admission.role, encryptionMode: 'plain' as const };
      const method = RPC_METHODS.DAEMON_REGISTRIES_FETCH;
      const request = { op: 'list', kind: 'skill', sourceId: source.id } as const;
      const boundary: MachineRpcAdmissionBoundary = {
        machineId: machine.id, resolveInstallationId: () => 'registry-installation',
        resolveCustodianAccountId: async () => owner.id, resolveHomeServerIdentityId: async () => 'registry-home',
        verifyMachineAdmission: async ({ context }) => {
          const result = await resolveMachineAdmission({ actorAccountId: context.actorAccountId, machineId: context.machineId, rpcMethod: method });
          return result.kind === 'admitted' && result.role === context.role;
        },
      };
      const rpc = new RpcHandlerManager({ scopePrefix: machine.id, encryptionMode: 'plain', logger: () => {},
        authorizeRequest: input => authorizeMachineRpcRequest(input, boundary) });
      registerMachineRegistriesRpcHandlers({ rpcHandlerManager: rpc, createHost: (signal, context) =>
        createCliRegistryHostV1({ ...{ rpcContext: context, machineAdmission: context?.machineAdmission },
          credentials: custodianCredentials, signal, pluginRuntime: plugins.controller }) });
      const readRaw = () => runWithServerHttpBaseUrl(home, () => rpc.handleRequest({
        method: `${machine.id}:${method}`, params: request, machineAdmission,
      }));
      if (readsFiles || copiesBoard || agent) {
        const socket = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => socket.close());
        vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
          version: 1, installationId: 'registry-installation', createdAt: 1,
          publicKey: Buffer.from(installation.ed25519PublicKey).toString('base64url'),
          privateKey: Buffer.from(installation.secretKey).toString('base64url'),
        });
      }
      if (agent) {
        const serverId = configuration.activeServerId;
        const happyHomeDir = plugins.happyHomeDir;
        const materializedDir = join(happyHomeDir, 'requester-materialized');
        const signal = new AbortController().signal;
        const registry = new ConnectedServiceRuntimeRegistry();
        const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
        const resolveOrigin = async () => ({ machineId: machine.id, serverIdentityId });
        const isCurrent = async () => {
          const publisher = sessionPublishers.get(agent.id);
          return publisher?.accountId === requester.id && publisher.machineId === machine.id;
        };
        const verifyMachineAdmissionCurrent = async () => {
          const current = await resolveMachineAdmission({ actorAccountId: requester.id, machineId: machine.id, rpcMethod: method });
          return current.kind === 'admitted' && current.role === machineAdmission.role;
        };
        const host = await createRequesterSessionControlRuntimeFixture({
          happyHomeDir, activeServerDir: happyHomeDir, serverId, serverHttpBaseUrl: home, machineId: machine.id,
          custodianAccountId: owner.id, credentials: custodianCredentials, connectedServicesMaterializationBaseDir: materializedDir,
          registry, trackedSessions, getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised',
        });
        onTestFinished(() => host.dispose());
        const bootstrap = await admitRequesterSessionBootstrap({
          bootstrap: { v: 1, disposition: 'ordinary_requester', credentials: encodeStoredCredentials(credentials) },
          existingSessionId: agent.id,
          boundary: { serverId, serverHttpBaseUrl: home, happyHomeDir, getObservedServerIdentityId: () => serverIdentityId },
          context: { signal, machineAdmission, verifyMachineAdmissionCurrent },
        });
        if (!bootstrap) throw new Error('Requester Session admission failed');
        onTestFinished(() => bootstrap.cleanupOnFailure());
        if (!await bootstrap.admitted.bindExistingSession(agent.id)) throw new Error('Requester Session custody binding failed');
        bootstrap.admitted.bindRuntimeMachineAdmissionCurrentness(verifyMachineAdmissionCurrent);
        const runtime = await createRequesterSessionRuntimeContext({
          bootstrap: bootstrap.admitted, bootstrapOwnership: 'borrowed', signal, providerAccountUsageStore: createProviderAccountUsageStore(),
          activeServerDir: happyHomeDir, connectedServicesMaterializationBaseDir: materializedDir,
          resolveQualifiedConnectedAccountV4Support: () => 'advertised',
          coordinatorInput: {
            machineId: machine.id, machineIdProvider: () => machine.id, runtimeId: 'registry-agent', happyHomeDir,
            logger: { debug() {}, info() {}, warn() {} },
            processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
            trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
            connectedServiceAuthGroupPreTurnSwitchCoordinator: host.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator,
          },
        });
        if (!runtime) throw new Error('Requester Session runtime failed');
        onTestFinished(() => runtime.dispose());
        const requesterCredentials = runtime.bootstrap.credentials;
        const execute = createDaemonSessionAccountActionExecutor({
          machineId: machine.id, serverId, serverHttpBaseUrl: home, token: requesterCredentials.token, credentials: requesterCredentials,
          requesterRuntime: runtime, anotherAccountSession: true, readAccountEncryptionMode: async () => runtime.bootstrap.accountEncryptionMode,
          createExecutor: getCurrentTurnWorkDepth => createCliActionExecutorFromCredentials({
            credentials: requesterCredentials, serverId, serverApiUrl: home, serverIdentityId, machineId: machine.id,
            pluginActionExecutionOwner: 'current_process', getCurrentTurnWorkDepth, requesterSessionBootstrap: runtime.bootstrap,
            savedSecretOperationContext: runtime.bootstrap.savedSecretOperationContext,
            actionsSettingsProvider: createSnapshotActionSettingsProvider(
              () => runtime.readAccountSettingsSnapshot(), runtime.bootstrap.savedSecretOperationContext),
          }),
          prepareExternalActionAuthorization: createDaemonSessionAccountActionAuthorizationPreparer({
            credentials: requesterCredentials, requesterRuntime: runtime, serverId, serverHttpBaseUrl: home, machineId: machine.id,
            externalActionAccountId: owner.id, resolveCurrentMachineExecutionOriginContext: resolveOrigin,
            isSessionCallerCurrent: async ({ caller }) => caller.sessionId === agent.id && await isCurrent(),
            isRuntimeCurrent: () => !signal.aborted,
            readTrackedSessionAttribution: sessionId => sessionId === agent.id ? runtime.bootstrap.attribution : undefined,
          }),
        });
        const result = await execute({
          kind: 'action.execute', actionId: 'registries.items.list', requestId: 'requester-registry-agent-action',
          input: { kind: 'skill', sourceIds: [source.id] }, surface: 'agent',
          witness: {
            turnId: 'registry-agent-turn', inputId: 'registry-agent-input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
            callerPermissionMode: 'read-only',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
            agentStartCaller: { kind: 'session', sessionId: agent.id, starterDepth: 0, turnDepth: 0 },
          },
        }, { sessionId: agent.id, isCurrent, signal });
        expect(result).toMatchObject({ ok: true, result: { pages: [{ status: { state: 'github_account_required' }, items: [] }] } });
        // The Agent of a guest's Session reads with the guest's own sign-in there; nothing is signed for it.
        expect(sessionActionMintStatuses).toEqual([]);
        expect(forgeAuthorization).toEqual([null]);
        expect(native).not.toHaveBeenCalled();
      } else if (readsFiles || copiesBoard) {
        const actionId = copiesBoard ? STORE_ADOPT_ACTION_ID_V1 : 'skills.install';
        const board = WorkBoardV1Schema.parse({ id: 'published-board', name: 'Requester Store Board', source: { picked: [] } });
        const pin = { sourceId: catalogSource.id, itemId: board.id, version: '1.0.0' };
        if (copiesBoard) {
          const frozen = freezeWorkBoardForStoreV1(board);
          if (!frozen) throw new Error('Expected the Board to be portable');
          const published = await homeApp.inject({ method: 'POST', url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`,
            headers: { authorization: `Bearer ${custodianCredentials.token}` }, payload: {
              slug: pin.itemId, kind: 'board', version: pin.version, title: board.name, summary: '', markdownDescription: '',
              galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Board publisher',
              payload: { kind: 'board', version: pin.version, artifactKind: frozen.header.kind, header: frozen.header, body: frozen.body },
            } });
          expect(published.statusCode).toBe(201);
        }
        const target = { kind: 'machine', machineId: machine.id } as const;
        const envelope = ExternalActionRequestEnvelopeSchema.parse({
          v: 1, requestId: 'requester-registry-action', target,
          input: copiesBoard ? { kind: 'board', source: pin }
            : { dryRun: true, source: { kind: 'registry', sourceId: source.id, itemId: 'example', version: '1'.repeat(40) } },
        });
        const issued = await homeApp.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
          headers: { authorization: `Bearer ${credentials.token}` }, payload: { v: 1, machineId: machine.id, envelope } });
        expect(issued.statusCode, issued.body).toBe(200);
        const root = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
        const executionAuthorization = sealExternalActionRequesterAccountContextV1({ authorization: root,
          credentials: encodeStoredCredentials(credentials), purpose: { kind: 'external_action' },
          invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
          ...installationRecipientFixture(installation), randomBytes: nacl.randomBytes });
        const execute = (own: typeof credentials, savedSecretOperationContext?: Parameters<typeof createCliActionDeps>[0]['savedSecretOperationContext']) =>
          createCliActionExecutorFromCredentials({ credentials: own, serverId: configuration.activeServerId, serverApiUrl: home,
            serverIdentityId, savedSecretOperationContext, machineId: machine.id,
            externalActionMachineInstallationId: 'registry-installation',
            externalActionMachineRequestPrivateKey: installation.secretKey,
            pluginActionExecutionOwner: 'current_process',
            ...(savedSecretOperationContext ? { actionsSettingsProvider: createSnapshotActionSettingsProvider(() => {
              const snapshot = savedSecretOperationContext.readSnapshot();
              if (!snapshot) throw new Error('Requester fixture settings are unavailable');
              return snapshot;
            }, savedSecretOperationContext) } : {}),
          });
        const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope, executionAuthorization, surface: 'ui',
          principal: ExternalActionServerPrincipalV1Schema.parse({ accountId: requester.id,
            authority: 'present_user',
            authentication: 'authentication' in root.binding ? root.binding.authentication : undefined }),
          currentMachineId: machine.id, currentAccountId: owner.id, currentInstallationId: 'registry-installation',
          currentServerId: configuration.activeServerId, currentServerHttpBaseUrl: home, externalActionMachineRequestPrivateKey: installation.secretKey,
          verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
            installationId: 'registry-installation', privateKey: installation.secretKey, serverHttpBaseUrl: home }),
          resolveTarget: async ({ target }) => target?.kind === 'machine' && target.machineId === machine.id ? target : null,
          executor: execute(custodianCredentials),
          prepareRequesterAccountContext: request => prepareInstalledRequesterAccountActionContext({ ...request,
            purpose: request.purpose ?? { kind: 'external_action' }, machineId: machine.id, serverId: configuration.activeServerId,
            serverHttpBaseUrl: home, ownCredentials: custodianCredentials,
            resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: machine.id, serverIdentityId }),
            createExecutor: admitted => execute(admitted.credentials, admitted.savedSecretOperationContext),
          }),
        });
        expect(result).toMatchObject({ kind: 'response' });
        if (result.kind === 'response' && !result.response.execution.ok) {
          expect(result.response.execution.ok, JSON.stringify(result.response.execution)).toBe(true);
        }
        if (copiesBoard) {
          if (result.kind !== 'response' || !result.response.execution.ok) throw new Error('Store copy did not complete');
          const receipt = StoreAdoptResultV1Schema.parse(result.response.execution.result);
          expect(receipt.artifactId).not.toBe(board.id);
          const url = `/v1/artifacts/${encodeURIComponent(receipt.artifactId)}`;
          const reader = await homeApp.inject({ method: 'GET', url, headers: { authorization: `Bearer ${credentials.token}` } });
          expect(reader.statusCode).toBe(200);
          expect(ArtifactHttpReadV1Schema.parse(reader.json())).toMatchObject({ id: receipt.artifactId, ownerAccountId: requester.id });
          const custodian = await homeApp.inject({ method: 'GET', url, headers: { authorization: `Bearer ${custodianCredentials.token}` } });
          expect(custodian.statusCode).toBe(404);
          const catalog = await homeApp.inject({ url: COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1 });
          expect(catalog.statusCode).toBe(200);
          expect(catalog.json().items).toContainEqual({ summary: expect.objectContaining({
            itemId: pin.itemId, adoption: { uses: 1, likes: 0, followers: 0 },
          }) });
          expect(await db.communityIndexUse.findMany({
            where: { listing: { slug: pin.itemId } }, select: { accountId: true },
          })).toEqual([{ accountId: requester.id }]);
          expect(forgeAuthorization).toEqual([]);
          expect(native).not.toHaveBeenCalled();
          return;
        }
        expect(result).toMatchObject({ kind: 'response', response: { execution: {
          ok: true, result: { items: [{ name: 'example', description: 'Requester-only skill' }] },
        } } });
        expect(forgeAuthorization.length).toBeGreaterThan(1);
        expect(new Set(forgeAuthorization)).toEqual(new Set([expectedAuth]));
        expect(native).not.toHaveBeenCalled();
      } else if (scenario === 'manage-public' || scenario === 'manage-raw-private') {
        const response = RegistryFetchResponseV1Schema.parse(await readRaw());
        expect(response).toMatchObject(isPublic ? { op: 'list', page: { status: { state: 'ok' }, items: [{ itemId: 'example' }] } }
          : { op: 'list', page: { status: { state: 'github_account_required' } } });
        expect(forgeAuthorization).toEqual(isPublic ? [null, null] : [null]);
        expect(native).not.toHaveBeenCalled();
      } else if (['custodian', 'manage', 'manage-connected', 'manage-public-requester'].some(value => value === scenario)) {
        const socket = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => socket.close());
        const actionId = 'registries.items.list';
        const input = { kind: 'skill', sourceIds: [source.id] };
        const target = { kind: 'machine', machineId: machine.id } as const;
        const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, target, requestId: 'registry-list', input });
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-registry-admission', binding: {
          accountId: requester.id, custodianAccountId: owner.id, authentication: { kind: 'account', tokenEpoch: 1 },
          accountEncryptionMode: 'plain', serverIdentityId: 'registry-home', machineId: machine.id, installationId: 'registry-installation',
          admittedMachineRole: admission.role, actionId, requestId: envelope.requestId, target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } });
        const requesterContext = await admitRequesterAccountActionContext({ credentials, authorization, serverId: configuration.activeServerId,
          serverIdentityId: 'registry-home', serverHttpBaseUrl: home, isCurrent: async () => true });
        if (!requesterContext) throw new Error('Requester invocation was not admitted');
        onTestFinished(() => requesterContext.dispose());
        const refused = scenario === 'manage';
        if (scenario === 'manage-connected') {
          const response = RegistryFetchResponseV1Schema.parse(await runWithServerHttpBaseUrl(home, () => rpc.invokeLocal(method, request, {
            rpcContext: { machineAdmission, callerInputAuthorization: requesterContext.authorization },
          })));
          expect(response).toMatchObject({ op: 'list', page: { status: { state: 'ok' }, items: [{ itemId: 'example' }] } });
        } else {
          const pending = createActionExecutor(createCliActionDeps({ credentials, token: credentials.token,
            sessionId: '', mode: 'plain', ctx: null, serverId: configuration.activeServerId, serverIdentityId: 'registry-home', serverHttpBaseUrl: home,
            savedSecretOperationContext: requesterContext.savedSecretOperationContext,
          })).execute(actionId, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            runtimeAccountId: requester.id, externalActionExecutionAuthorization: requesterContext.authorization });
          const first = delaysHomeFeatures
            ? await Promise.race([pending.then(() => 'public list'), homeFeatureReadStarted.promise])
                .finally(() => releaseHomeFeatures.resolve())
            : undefined;
          const result = await pending;
          if (delaysHomeFeatures) expect(first).toBe('public list');
          expect(result).toMatchObject({ ok: true, result: { pages: [refused ? {
            status: { state: 'github_account_required' }, items: [],
          } : { status: { state: 'ok' }, items: [{ itemId: 'example' }] }] } });
        }
        expect(forgeAuthorization).toEqual(refused ? [expectedAuth] : [expectedAuth, expectedAuth]);
        if (scenario !== 'custodian') expect(native).not.toHaveBeenCalled();
      } else {
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home,
          ...(scenario === 'missing-admission' ? {} : { machineAdmission: { actorAccountId: admission.actorAccountId,
            custodianAccountId: admission.custodianAccountId,
            ...(scenario === 'missing-role' || scenario === 'custodian-missing-role' ? {} : { role: admission.role }) } }),
          snapshot: { ...snapshotFor(credentials), connectedPurposeCatalog: purposeCatalog }, isCurrent: async () => true });
        const read = readRegistryConnectedAccountTokenV1({ source, operationContext, controller: plugins.controller });
        if (scenario === 'custodian-missing-role') {
          await expect(read).resolves.toEqual({ value: 'native-registry-fixture', origin: 'https://api.github.com' });
          expect(native).toHaveBeenCalledWith({ hostname: 'github.com', signal: expect.any(AbortSignal) });
        } else if (scenario === 'foreign-token') {
          await expect(read).rejects.toMatchObject({ status: { state: 'auth_failed' } });
          expect(native).not.toHaveBeenCalled();
        } else if (scenario === 'invalid-selection') {
          await expect(read).rejects.toMatchObject({ status: { state: 'unreachable' } });
          expect(native).not.toHaveBeenCalled();
        } else if (scenario === 'no-login') {
          await expect(read).resolves.toBeNull();
          expect(native).toHaveBeenCalledOnce();
        } else {
          await expect(read).resolves.toEqual(scenario === 'missing-admission' ? null : { state: 'github_account_required' });
          expect(native).not.toHaveBeenCalled();
        }
      }
      expect(await db.userKVStore.count({ where: { accountId: owner.id } })).toBe(0);
    });
});
