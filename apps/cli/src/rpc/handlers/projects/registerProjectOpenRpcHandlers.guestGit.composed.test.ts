import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { request as forward } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PluginConnectedAccountDescriptorContributionV2Schema, ScmHostingProviderContributionSchema,
  type QualifiedConnectedAccountPurposeBindingsV1 } from '@happier-dev/protocol';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import type { ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { GITHUB_SCM_HOSTING_PROVIDER_ID, PLUGIN_MANIFEST as COLD_GITHUB_MANIFEST, githubHostingProviderAdapter,
  githubPullRequestAdapter, githubRepositoryProvisioningAdapter } from '@happier-dev/plugins-scm-github';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { startGitSmartHttpFixture } from '@/testkit/scm/gitSmartHttpFixture';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createProjectSetupTrustRowCipher } from '@/workspaces/projectSetup/projectSetupTrust';
import { createGitScmBackendRuntimeRegistration } from '../../../../../../packages/plugins/scm-git/src/backend';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { registerProjectOpenRpcHandlers } from './registerProjectOpenRpcHandlers';

// Daemon composition is startup work, not part of one Open's deadline.
await import('@/api/api');

const GITHUB = PluginManifestV2Schema.parse(COLD_GITHUB_MANIFEST);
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
  forgeAccepts?: string; ref?: string; authentication?: 'connected_account' }>) {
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
  const relayed: (string | null)[] = [];
  const send = globalThis.fetch;
  vi.stubGlobal('fetch', async (resource: string | URL | Request, init?: RequestInit) => {
    const url = String(resource instanceof Request ? resource.url : resource);
    const authorization = new Headers(init?.headers ?? (resource instanceof Request ? resource.headers : undefined)).get('authorization');
    if (url.startsWith(`${CLONE_URL}/`)) { relayed.push(authorization); return send(url.replace(CLONE_URL, forge.url), init); }
    if (!url.startsWith('https://api.github.com/')) return send(resource, init);
    if (input.visibility === 'private' && !authorization) return new Response(null, { status: 404 });
    return Response.json({ full_name: 'octocat/selected', html_url: CLONE_URL.slice(0, -4), clone_url: CLONE_URL,
      visibility: input.visibility, default_branch: 'main' });
  });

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

  // Home's signed admission, reduced to the facets Open reads; Home's HTTP is the only other stand-in.
  const projection = { accountId: input.requester, serverId: 'srv_test_home', accountEncryptionMode: 'plain' as const,
    projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes }),
    resolveProjectTrustRowCipher: async () => createProjectSetupTrustRowCipher({ mode: 'plain', material: null,
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }) }),
    resolveMachineContentEncryptionContext: () => ({ encryptionMode: 'plain' as const }),
    isCurrent: async () => true, readArtifact: async () => null };
  Object.defineProperty(projection, requesterActionContext, { value: { accountId: input.requester, savedSecretOperationContext: {} }, enumerable: false });
  const authorization = { v: 1, token: 'admitted-requester-fixture', binding: {
    accountId: input.requester, custodianAccountId: 'owner', serverIdentityId: 'srv_test_home', machineId: 'machine', installationId: 'installation',
    actionId: 'projects.open', accountEncryptionMode: 'plain', authentication: { kind: 'terminal', tokenEpoch: 0 }, requestId: 'open-guest-git',
    requestEnvelopeDigest: 'A'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
  }, requesterAccountProjection: projection, requesterHttpProjection: {
    accountId: input.requester, serverId: 'srv_test_home', serverIdentityId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example',
    accountEncryptionMode: 'plain', isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-requester-proof': input.requester }),
  } } satisfies ExternalActionExecutionAuthorizationV1;
  vi.spyOn(axios, 'get').mockImplementation(async url => url.includes('/v1/machines/')
    ? { status: 200, data: { machine: { id: 'machine', active: true, installationId: 'installation', storageMode: 'plain',
      metadataVersion: 1, daemonStateVersion: 0, daemonState: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      metadata: encodePlainMachineStoredContent({ host: 'machine', platform: 'linux', homeDir: '/home/user', happyCliVersion: 'test',
        happyHomeDir: '/home/user/.happier' }) } } }
    : { status: 200, data: { mode: 'plain', updatedAt: 0 } });
  const rows: ProjectAccountRowV1[] = [];
  vi.spyOn(axios, 'post').mockImplementation(createProjectAccountRowsHttpBoundary(rows));
  const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user', callerInputAuthorization: authorization,
    machineAdmission: { actorAccountId: input.requester, custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation',
      role: input.requester === 'owner' ? 'manage' : 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
  const handlers = new Map<string, RpcHandler<unknown, unknown>>();
  const registrar: RpcHandlerRegistrar = { registerHandler: (method, handler) => { handlers.set(method, handler as RpcHandler<unknown, unknown>); } };
  registerProjectOpenRpcHandlers(registrar, { serverId: 'srv_test_home', machineId: 'machine', runtime: {
    serverId: 'srv_test_home', serverHttpBaseUrl: 'https://home.example', machineId: 'machine', accountId: 'owner', registry,
    readCredentials: async () => { throw new Error('An admitted Open must not read the owner’s login'); },
    readAgentIsolation: () => ({ enabled: false }),
    prepareRequesterCredentials: async () => ({ connectedAccounts: guest, dispose: async () => undefined }),
  } });
  const result = await handlers.get(RPC_METHODS.PROJECTS_OPEN)!({ serverId: 'srv_test_home', machineId: 'machine',
    source: { kind: 'repository', selector: { provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'octocat/selected', visibility: input.visibility }, protocol: 'https' } },
    ...(input.ref ? { ref: input.ref } : {}),
    materialization: { kind: 'clone', destinationParentPath: root, destinationDirectoryName: 'selected',
      ...(input.authentication ? { authentication: input.authentication } : {}) } }, context);
  return { result, forge,
    /** Whose account was opened, and which sign-ins reached the forge through the relay or straight from Git. */
    used: [...new Set(used)], relayed: [...new Set(relayed)], direct: [...new Set(direct)],
    sentinel: () => readFile(join(root, 'selected', 'sentinel.txt'), 'utf8') };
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
    expect(opened.result).toMatchObject({ kind: 'refused', code: 'REMOTE_AUTH_REQUIRED', effectAttempted: false });
  });

  it.each([undefined, 'refs/heads/feature/project-files'])('opens a public repository for a guest without an account and without any sign-in (ref %s)', async ref => {
    const opened = await open({ requester: 'guest', visibility: 'public', ...(ref ? { ref } : {}) });
    expect(opened.direct).toEqual([]);
    expect(opened.relayed).toEqual([null]);
    expect(opened.used).toEqual([]);
    expect(opened.result, JSON.stringify(opened.result)).toMatchObject({ kind: 'opened' });
    expect(await opened.sentinel()).toBe(ref ? 'selected branch\n' : 'default branch\n');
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
