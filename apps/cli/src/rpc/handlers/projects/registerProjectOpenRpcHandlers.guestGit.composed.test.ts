import axios from 'axios';
import nacl from 'tweetnacl';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { request as forward } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { PluginConnectedAccountDescriptorContributionV2Schema, ScmHostingProviderContributionSchema,
  type QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { emptyConnectedAccountCatalogRecordV1, sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import type { ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { GITHUB_SCM_HOSTING_PROVIDER_ID, PLUGIN_MANIFEST as COLD_GITHUB_MANIFEST, githubHostingProviderAdapter,
  githubPullRequestAdapter, githubRepositoryProvisioningAdapter } from '@happier-dev/plugins-scm-github';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { readProjectRequestRowsScopeV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import type { ProjectAccountWorkspaceRefV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { selectHostRequesterWorkspaceIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { prepareRequesterOperationMaterial } from '@/daemon/connectedServices/purposeBindings/requesterOperationMaterial';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readDeploymentSourceIntentForHost } from '@/deployments/readDeploymentSourceIntentForHost';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { prepareAccountSettingsV2Content } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { startGitSmartHttpFixture } from '@/testkit/scm/gitSmartHttpFixture';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { logger } from '@/ui/logger';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createProjectSetupTrustRowCipher } from '@/workspaces/projectSetup/projectSetupTrust';
import { createGitScmBackendRuntimeRegistration } from '../../../../../../packages/plugins/scm-git/src/backend';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { registerProjectOpenRpcHandlers } from './registerProjectOpenRpcHandlers';

// Daemon composition is startup work, not part of one Open's deadline.
await import('@/api/api');

const GITHUB = PluginManifestV2Schema.parse(COLD_GITHUB_MANIFEST);
const SOURCE_ID = 'team-repository';
const CLONE_URL = 'https://github.com/octocat/selected.git';
const OWNER_TOKEN = 'fixture-owner-login';
const GUEST_TOKEN = 'fixture-guest-account';
const basic = (token: string) => `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;

/** Real purpose-binding owner; only its store, Account metadata and the credential producer are stand-ins. */
function accounts(accountId: string, source: Readonly<{ token?: string; nativeToken?: string; unreadable?: boolean }>, used: string[]) {
  const service = { pluginId: GITHUB.id, localId: 'github-account' };
  const account = { service, accountId };
  const bindings: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: source.token ? [{
    purpose: { consumer: { pluginId: GITHUB.id, localId: 'github' }, purpose: 'authentication' }, target: { kind: 'account', account } }] : [] };
  const headers = (token: string) => ({ kind: 'httpHeaders' as const, headers: { authorization: `Bearer ${token}` } });
  return createConnectedAccountPurposeBindingOwner({
    store: { read: async () => bindings, update: async () => { throw new Error('Open must not change defaults'); }, subscribe: () => ({ dispose() {} }) },
    selectTarget: async () => { throw new Error('This Open selects no account'); },
    resolveTarget: async () => ({ displayName: accountId, account }),
    assertTargetAccountMaterializable: async () => undefined,
    materializeAccount: async () => { used.push(accountId); if (source.unreadable) throw new Error('The account can’t be opened'); return headers(source.token!); },
    ...(source.nativeToken ? { materializeNative: async () => { used.push(accountId); return headers(source.nativeToken!); } } : {}),
    projectTargetAccounts: async () => ({ status: 'complete', accounts: source.token ? [{ account, displayName: accountId, state: 'connected',
      connectedAccountOrigins: ['https://github.com'], connectedAccountBases: ['https://github.com'] }] : [] }),
  });
}

/** One Open through the registered route on a Machine whose owner turned isolation off and is signed in to GitHub. */
async function open(input: Readonly<{ requester: 'owner' | 'guest'; guestAccount?: true | 'unreadable'; visibility: 'public' | 'private';
  forgeAccepts?: string; ref?: string; authentication?: 'connected_account'; requesterHomeUnavailable?: true }>) {
  const root = await mkdtemp(join(tmpdir(), 'happier-open-guest-git-'));
  const forge = await startGitSmartHttpFixture(input.forgeAccepts ? { authorization: basic(input.forgeAccepts) } : {});
  onTestFinished(async () => { await forge.close(); await rm(root, { recursive: true, force: true }); });
  // Git reaches the forge directly only through this HTTPS front, which the owner's own Git settings name and sign in to.
  const tls = await createEphemeralTlsServerFixture();
  const direct: (string | null)[] = [];
  const front = createServer({ key: await readFile(tls.privateKeyPath), cert: await readFile(tls.leafCertificatePath) }, (request, response) => {
    direct.push(request.headers.authorization ?? null);
    const upstream = forward(`${forge.url.replace('/repository.git', '')}${request.url}`, { method: request.method, headers: request.headers }, answer => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    });
    upstream.once('error', () => response.destroy());
    request.pipe(upstream);
  });
  await new Promise<void>(resolve => front.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => { front.closeAllConnections(); await new Promise(resolve => front.close(resolve)); await tls.cleanup(); });
  const frontUrl = `https://127.0.0.1:${(front.address() as AddressInfo).port}/repository.git`;
  const ownerConfig = join(root, 'owner.gitconfig');
  await writeFile(ownerConfig, `[url "${frontUrl}"]\n\tinsteadOf = ${CLONE_URL}\n[http "${frontUrl}"]\n\tsslCAInfo = ${tls.caCertificatePath}\n\textraHeader = Authorization: ${basic(OWNER_TOKEN)}\n`);
  vi.stubEnv('GIT_CONFIG_GLOBAL', ownerConfig);
  // Git can't leave this host any other way.
  vi.stubEnv('no_proxy', '127.0.0.1');
  vi.stubEnv('NO_PROXY', '127.0.0.1');
  vi.stubEnv('https_proxy', 'http://127.0.0.1:9');
  vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:9');
  const useRequesterMaterial = input.requester === 'guest' && !input.guestAccount;
  // An encrypted guest's binding is never read here, so only an unencrypted one still opens that material.
  const encryptedGuest = useRequesterMaterial && !input.requesterHomeUnavailable;
  const relayed: (string | null)[] = [];
  const send = globalThis.fetch;
  vi.stubGlobal('fetch', async (resource: string | URL | Request, init?: RequestInit) => {
    const url = String(resource instanceof Request ? resource.url : resource);
    const authorization = new Headers(init?.headers ?? (resource instanceof Request ? resource.headers : undefined)).get('authorization');
    if (url.startsWith(`${CLONE_URL}/`)) { relayed.push(authorization); return send(url.replace(CLONE_URL, forge.url), init); }
    if (url === 'https://home.example/v1/features/authenticated') {
      return Response.json({ features: {}, capabilities: { serverIdentity: {
        serverIdentityId: input.requesterHomeUnavailable ? 'wrong_home' : 'srv_test_home',
      } } });
    }
    if (!url.startsWith('https://api.github.com/')) return send(resource, init);
    if (input.visibility === 'private' && !authorization) return new Response(null, { status: 404 });
    return Response.json({ full_name: 'octocat/selected', html_url: CLONE_URL.slice(0, -4), clone_url: CLONE_URL,
      visibility: input.visibility, default_branch: 'main' });
  });

  const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: input.requester })).toString('base64url')}.signature`,
    encryption: encryptedGuest ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(36) } : null };
  const mode = encryptedGuest ? 'e2ee' : 'plain';
  const used: string[] = [];
  const owner = accounts('owner', { nativeToken: OWNER_TOKEN }, used);
  const guest = accounts('guest', input.guestAccount ? { token: GUEST_TOKEN, unreadable: input.guestAccount === 'unreadable' } : {}, used);
  const registration = createGitScmBackendRuntimeRegistration();
  const runtime = registration.runtime!;
  const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
    definition: { id: registration.id, kind: 'git' }, qualifiedId: `happier.scm.backend.git:${registration.id}`,
    executableDefinition: { repoModes: runtime.repoModes, capabilities: runtime.capabilities, commands: runtime.commands }, registration,
    hostingProviderRuntimeServices: createHostScmHostingProviderRuntimeServices({
      contributes: {
        scmHostingProviders: [{ id: 'github', provenance: 'external', source: { kind: 'path' }, pluginId: GITHUB.id,
          definition: ScmHostingProviderContributionSchema.parse(GITHUB.contributes.scmHostingProviders![0]) }],
        connectedAccountDescriptors: [{ provenance: 'external', source: { kind: 'path' }, pluginId: GITHUB.id,
          definition: PluginConnectedAccountDescriptorContributionV2Schema.parse(GITHUB.contributes.connectedAccountDescriptors![0]) }],
      },
      scmHostingProvidersById: new Map([[GITHUB_SCM_HOSTING_PROVIDER_ID, { pluginId: GITHUB.id, occurrenceId: 'open-guest-git', registration: {
        id: 'github', adapter: { routing: githubHostingProviderAdapter, pullRequests: githubPullRequestAdapter,
          repositoryClone: githubRepositoryProvisioningAdapter } } }]]),
      resolveConnectedAccountPurposeBindingOwner: () => owner,
    }) })]);

  // The other cases supply their established projection. The empty-binding cases exercise real encrypted requester custody.
  const projection = { accountId: input.requester, serverId: 'srv_test_home', accountEncryptionMode: 'plain' as const,
    projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
    resolveProjectTrustRowCipher: async () => createProjectSetupTrustRowCipher({ mode: 'plain', material: null,
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }) }),
    resolveMachineContentEncryptionContext: () => ({ encryptionMode: 'plain' as const }),
    isCurrent: async () => true, readArtifact: async () => null };
  Object.defineProperty(projection, requesterActionContext, { value: { accountId: input.requester, savedSecretOperationContext: {} }, enumerable: false });
  const authorization = { v: 1, token: 'admitted-requester-fixture', binding: {
    accountId: input.requester, custodianAccountId: 'owner', serverIdentityId: 'srv_test_home', machineId: 'machine', installationId: 'installation',
    actionId: 'projects.open', accountEncryptionMode: mode, authentication: { kind: 'terminal', tokenEpoch: 0 }, requestId: 'open-guest-git',
    requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
  }, requesterAccountProjection: projection, requesterHttpProjection: {
    accountId: input.requester, serverId: 'srv_test_home', serverIdentityId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example',
    accountEncryptionMode: mode, isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-requester-proof': input.requester }),
  } } satisfies ExternalActionExecutionAuthorizationV1;
  const currentness = { mode, updatedAt: 1, version: 1, settingsVersion: 1, accountScopedWriteV2At: null,
    signingKeyFingerprint: credentials.encryption ? 'fixture-signing-fingerprint' : null,
    contentKeyFingerprint: credentials.encryption ? computeAccountEncryptionMigrateKeyFingerprintV1(
      nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(credentials.encryption.secret)).publicKey) : null };
  const writePolicy = admitAccountWritePolicy(currentness);
  const settingsContent = prepareAccountSettingsV2Content({ credentials, raw: {}, writePolicy,
    envelopeKind: credentials.encryption ? 'encrypted' : 'plain', randomBytes });
  const catalogContent = sealConnectedAccountCatalogContentV1({
    mode, material: resolveCliAccountScopedCryptoMaterial(credentials), writePolicy,
    record: emptyConnectedAccountCatalogRecordV1('purposes'),
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: input.requester } };
    if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: settingsContent, version: 1 } };
    if (url.endsWith('/v1/account/entity-rows/connected-accounts/purposes')) {
      return { status: 200, data: { status: 'present', revision: 1, content: catalogContent } };
    }
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
    if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode, updatedAt: 1 } };
    if (url.includes('/v1/machines/')) return { status: 200, data: { machine: { id: 'machine', active: true, installationId: 'installation', storageMode: 'plain',
      ...(useRequesterMaterial ? { access: { custodian: { accountId: 'owner', displayName: 'Owner' },
        role: 'use', resourceMode: 'plain', accessState: 'ready' } } : {}),
      metadataVersion: 1, daemonStateVersion: 0, daemonState: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      metadata: encodePlainMachineStoredContent({ host: 'machine', platform: 'linux', homeDir: '/home/user', happyCliVersion: 'test',
        happyHomeDir: '/home/user/.happier' }) } } };
    throw new Error(`Unexpected Home GET ${url}`);
  });
  const signal = new AbortController().signal;
  const channel = useRequesterMaterial ? await createRequesterCurrentnessSocketHarness() : null;
  if (channel) onTestFinished(() => channel.close());
  const diagnostics = vi.spyOn(logger, 'warnLocalFile');
  // The guest's App sends the folders they have here with each request that needs them; before the Open they have none.
  let guestFolders: ProjectAccountWorkspaceRefV1[] = [];
  const requesterInvocation = (actionId: 'projects.open' | 'deployments.deploy') => {
    const projected = projectExternalActionRequesterInvocationV1({ actionId, account: { accountId: input.requester, serverId: 'srv_test_home' },
      target: { kind: 'machine', machineId: 'machine' }, authentication: { kind: 'terminal', tokenEpoch: 0 },
      context: { actionCaller: { kind: 'host' }, surface: 'ui', authority: 'present_user' },
      requesterPolicy: { requestId: 'open-guest-git', input: {}, settings: normalizeActionsSettingsV1({}), settingsVersion: 1,
        settingsWithheld: true,
        ...(encryptedGuest && readProjectRequestRowsScopeV1(actionId, {}, 'machine')?.kind === 'projects' ? { projectRows: { workspaceRefs: guestFolders } } : {}) } });
    if (!projected || 'ok' in projected) throw new Error(`The guest's App refused: ${JSON.stringify(projected)}`);
    return projected;
  };
  const admit = async (actionId: 'projects.open' | 'deployments.deploy') => {
    const admitted = await admitRequesterAccountActionContext({
      authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: authorization.v, token: authorization.token,
        binding: { ...authorization.binding, actionId } }),
      // Another person's Machine receives the requester's sign-in and no Account key.
      credentials: { ...credentials, encryption: null },
      invocation: requesterInvocation(actionId),
      serverId: 'srv_test_home', serverIdentityId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example',
      isCurrent: async () => true, signal,
    });
    if (!admitted) throw new Error(`Requester admission failed for ${actionId}`);
    onTestFinished(() => admitted.dispose());
    return { ...admitted.authorization, requesterAccountProjection: admitted.authorization.requesterAccountProjection,
      requesterHttpProjection: authorization.requesterHttpProjection };
  };
  const callerInputAuthorization = useRequesterMaterial ? await admit('projects.open') : authorization;
  const rows: ProjectAccountRowV1[] = [];
  vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary(rows));
  const machineAdmission = { actorAccountId: input.requester, custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation',
    role: input.requester === 'owner' ? 'manage' as const : 'use' as const, encryptionMode: 'plain' as const };
  const context: RpcHandlerContext = { signal, callerAuthority: 'present_user', callerInputAuthorization,
    machineAdmission, verifyMachineAdmissionCurrent: async () => true };
  const handlers = new Map<string, RpcHandler<unknown, unknown>>();
  const registrar: RpcHandlerRegistrar = { registerHandler: (method, handler) => { handlers.set(method, handler as RpcHandler<unknown, unknown>); } };
  const reloadController = createPluginReloadController();
  registerProjectOpenRpcHandlers(registrar, { serverId: 'srv_test_home', machineId: 'machine', runtime: {
    serverId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example', machineId: 'machine', accountId: 'owner', registry,
    readCredentials: async () => {
      // For an encrypted guest, the Machine reads its own record with its own sign-in. Nothing else asks for it.
      if (useRequesterMaterial) return { token: 'fixture-owner-home', encryption: null };
      throw new Error('An admitted Open must not read the owner’s login');
    },
    readAgentIsolation: () => ({ enabled: false }),
    prepareRequesterCredentials: async (requesterAccount, requestSignal) => useRequesterMaterial
      ? await prepareRequesterOperationMaterial({ requesterAccount, reloadController, signal: requestSignal })
      : { connectedAccounts: guest, dispose: async () => undefined },
  } });
  const selector = { provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'octocat/selected', cloneUrl: CLONE_URL, visibility: input.visibility }, protocol: 'https' };
  if (useRequesterMaterial) vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: ProjectSourcesReadOutputV1Schema.parse({
    ok: true, canManage: false, source: { id: SOURCE_ID, revision: 1, name: 'Team app', audience: [],
      owner: { kind: 'team', teamId: 'team' }, createdByAccountId: 'owner', repository: selector },
  }) });
  const result = await handlers.get(RPC_METHODS.PROJECTS_OPEN)!({ serverId: 'srv_test_home', machineId: 'machine',
    source: useRequesterMaterial ? { kind: 'source', id: SOURCE_ID, revision: 1, selector } : { kind: 'repository', selector },
    ...(input.ref ? { ref: input.ref } : {}),
    materialization: { kind: 'clone', destinationParentPath: root, destinationDirectoryName: 'selected',
      ...(input.authentication ? { authentication: input.authentication } : {}) } }, context);
  const opened = OpenProjectResultV1Schema.safeParse(result);
  if (opened.success && opened.data.kind === 'opened') guestFolders = opened.data.accountRows ?? [];
  const directory = join(root, 'selected');
  async function captureDeploymentSource() {
    const deploymentRuntime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
    onTestFinished(() => deploymentRuntime.dispose());
    const environment = createDeploymentEnvironmentDetailV1();
    environment.content.definition = { kind: 'repository', ref: input.ref ?? 'main' };
    return await readDeploymentSourceIntentForHost({
      host: {
        credentials: { token: 'fixture-owner-home', encryption: null },
        serverId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example', machineId: 'machine',
        assertAuthority: async () => signal.throwIfAborted(),
        resolveRequesterIdentity: async actionContext => selectHostRequesterWorkspaceIdentity({
          actionContext, hostHomeServerIdentityId: 'srv_test_home', hostCustodianAccountId: 'owner',
          hostExecutionTarget: { machineId: 'machine', installationId: 'installation' },
        }, () => ({ enabled: false })),
      },
      request: { environment: { ...environment, environment: { ...environment.environment, projectSourceId: SOURCE_ID } },
        actionId: 'deployments.deploy', context: {
          authority: 'present_user', externalActionExecutionAuthorization: await admit('deployments.deploy'),
          // With isolation off a guest who may only use this Machine deploys from their own checkout here.
          machineAdmission,
          verifyMachineAdmissionCurrent: context.verifyMachineAdmissionCurrent, signal,
        },
      },
    });
  }
  return { result, forge, directory, captureDeploymentSource,
    diagnostic: diagnostics.mock.calls.find(([name]) => name === '[Project Open] Settlement failed')?.[1],
    /** Whose account was opened, and which sign-ins reached the forge through the relay or straight from Git. */
    used: [...new Set(used)], relayed: [...new Set(relayed)], direct: [...new Set(direct)],
    sentinel: () => readFile(join(directory, 'sentinel.txt'), 'utf8') };
}

beforeEach(async () => { await seedTestServerProfile({ id: 'srv_test_home', homeId: 'srv_test_home', serverUrl: 'https://home.example' }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); withdrawActiveProjectAccountRowsSnapshot(); });

describe('Git sign-in for Project Open where the Machine’s owner turned isolation off', () => {
  it('opens a private repository with the owner’s own Git sign-in for the owner', async () => {
    const opened = await open({ requester: 'owner', visibility: 'private', forgeAccepts: OWNER_TOKEN });
    expect(opened.result, JSON.stringify(opened.result)).toMatchObject({ kind: 'opened' });
    expect(opened.direct).toEqual([basic(OWNER_TOKEN)]);
    expect(opened.relayed).toEqual([]);
  });

  it('checks out a later ref after the clone (the ref fetch reads the remote’s host)', async () => {
    const opened = await open({ requester: 'owner', visibility: 'private', forgeAccepts: OWNER_TOKEN, ref: 'refs/heads/feature/project-files' });
    expect(opened.result, JSON.stringify(opened.result)).toMatchObject({ kind: 'opened' });
    expect(await opened.sentinel()).toBe('selected branch\n');
  });

  it('refuses a private repository to a guest without an account, and never uses the owner’s sign-in', async () => {
    const opened = await open({ requester: 'guest', visibility: 'private', forgeAccepts: OWNER_TOKEN });
    expect(opened.used).toEqual([]);
    expect(opened.forge.requests).toEqual([]);
    expect(opened.result).toMatchObject({ kind: 'refused', code: 'REMOTE_AUTH_REQUIRED', effectAttempted: false,
      remediation: { kind: 'auth_required', label: expect.stringContaining('someone else’s computer') } });
    expect(opened.result).not.toMatchObject({ remediation: { action: 'connect_github' } });
    await expect(stat(opened.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('preserves the requester admission failure when hosting discovery cannot initialize its material', async () => {
    const opened = await open({ requester: 'guest', visibility: 'public', requesterHomeUnavailable: true });
    expect(opened.result, JSON.stringify(opened.diagnostic)).toMatchObject({ kind: 'refused', effectAttempted: false,
      failureCause: { phase: 'scm.hosting_provider', errorCode: 'agent_isolation_unavailable' } });
    expect(opened.forge.requests).toEqual([]);
  });

  it.each([undefined, 'feature/project-files'])('opens a public repository and selects its checkout for the same guest Account’s deployment (ref %s)', async ref => {
    const opened = await open({ requester: 'guest', visibility: 'public', ...(ref ? { ref } : {}) });
    expect(opened.direct).toEqual([]);
    expect(opened.result, JSON.stringify({ result: opened.result, diagnostic: opened.diagnostic })).toMatchObject({ kind: 'opened' });
    expect(opened.relayed).toEqual([null]);
    expect(opened.used).toEqual([]);
    expect(await opened.sentinel()).toBe(ref ? 'selected branch\n' : 'default branch\n');
    const gitRequests = opened.forge.requests.length;
    expect(gitRequests).toBeGreaterThan(0);
    expect(opened.forge.requests.every(request => !request.hadAuthorizationHeader)).toBe(true);
    const sha = execFileSync('git', ['rev-parse', `refs/heads/${ref ?? 'main'}`],
      { cwd: opened.forge.sourceRepositoryPath, encoding: 'utf8' }).trim();
    await expect(opened.captureDeploymentSource()).resolves.toMatchObject({
      workspace: { rootPath: opened.directory },
      sourceIntent: { kind: 'repository', projectSourceId: SOURCE_ID, sourceRevision: 1, sha },
    });
    expect(opened.forge.requests).toHaveLength(gitRequests);
  });

  it('opens a private repository and a later ref with the guest’s own account only', async () => {
    const opened = await open({ requester: 'guest', guestAccount: true, visibility: 'private', forgeAccepts: GUEST_TOKEN,
      ref: 'refs/heads/feature/project-files' });
    expect(opened.direct).toEqual([]);
    expect(opened.used).toEqual(['guest']);
    expect(opened.relayed).toEqual([basic(GUEST_TOKEN)]);
    expect(opened.result, JSON.stringify(opened.result)).toMatchObject({ kind: 'opened' });
    expect(await opened.sentinel()).toBe('selected branch\n');
  });

  it('never retries without a sign-in after the forge refused the guest’s own account', async () => {
    const opened = await open({ requester: 'guest', guestAccount: true, visibility: 'public', forgeAccepts: OWNER_TOKEN });
    expect(opened.relayed).toEqual([basic(GUEST_TOKEN)]);
    expect(opened.result).toMatchObject({ kind: 'refused', code: 'REMOTE_AUTH_REQUIRED' });
  });

  it('refuses a public repository when the guest asked for an account they don’t have', async () => {
    const opened = await open({ requester: 'guest', visibility: 'public', authentication: 'connected_account' });
    expect(opened.used).toEqual([]);
    expect(opened.forge.requests).toEqual([]);
    expect(opened.result).toMatchObject({ kind: 'refused', code: 'REMOTE_AUTH_REQUIRED', effectAttempted: false });
  });

  it('refuses a public repository when the guest’s own account can’t be opened', async () => {
    const opened = await open({ requester: 'guest', guestAccount: 'unreadable', visibility: 'public' });
    expect(opened.used).toEqual(['guest']);
    expect(opened.forge.requests).toEqual([]);
    expect(opened.result).toMatchObject({ kind: 'refused', effectAttempted: false });
  });
});
