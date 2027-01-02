import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { resolveInstalledOrganizationPolicy } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { Server } from 'socket.io';
import { ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, buildAccountDirectoryLinkHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/registries';
import { expect, it, vi } from 'vitest';

import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { executeCliConnectedCommunityIndexPublisher } from '@/api/communityIndexPublisher';
import { authenticateCliAccountService } from '@/auth/accountService/cliAccountServiceAuth';
import { createCliAccountServiceSessionOwner } from '@/auth/accountService/cliAccountServiceSession';
import { refreshCliDesignCloudPublication } from '@/session/actions/cliActionDeps/designCloudRefresh';
import { withTempDir } from '@/testkit/fs/tempDir';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import credentialAxios, { accountServiceCredentialAxios } from '@/api/client/credentialAxios';
import { createMachineSocketTransport } from '@/api/machine/connection/createMachineSocketTransport';
import { configuration, reloadConfiguration } from '@/configuration';
import { prepareDaemonHomeIrohTransport } from '@/daemon/peer/iroh/daemonHomeIrohTransport';
import { addServerProfile } from '@/server/serverProfiles';
import { probeServerVersion } from '@/server/serverTest';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { retainManagedHomeHttpsRoute } from './resolveManagedHomeHttpsTransport';
import {
  fetchHomeConnectionObservation, fetchWithConfiguredHomeTransport, fetchWithRecheckedHomeTransport, prepareConfiguredManagedCertificateForUrl, prepareHomeCertificateTrial, resolveConfiguredHomeTransportForUrl,
} from './resolveHomeTransportForUrl';

const native = vi.hoisted(() => ({
  prepareManagedHomeHttps: vi.fn(),
  stopManagedHomeHttps: vi.fn(),
}));
// Replace the operating-system signer/listener boundary. Axios, fetch, polling and upgrade are real.
vi.mock('@happier-dev/iroh-native/node', async importOriginal => ({
  ...await importOriginal<typeof import('@happier-dev/iroh-native/node')>(),
  resolveIrohNodeAddonPath: () => import.meta.filename,
  loadIrohNodeNativeAtPath: () => ({ available: true, native }),
}));

const admissionHeader = 'x-happier-home-client-certificate-admission';

it('uses the locked native grant for prefixed HTTPS reads and a polling-to-WebSocket connection', async () => {
  const origin = 'https://managed-home.invalid:8443';
  const endpoint = `${origin}/home`;
  const capabilities = new Map([['home-admission', 'home'], ['account-admission', 'account'], ['renewed-admission', 'renewed']]);
  let homeHandle = 'home';
  let homeCapability = 'home-admission';
  const seen: string[] = [];
  const http = createServer(async (request, response) => {
    const capability = request.headers[admissionHeader];
    const binding = typeof capability === 'string' ? capabilities.get(capability) : undefined;
    if (!binding) {
      response.writeHead(403).end();
      return;
    }
    seen.push(request.url ?? '');
    if (request.url === '/account/v1/auth/mtls') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const directorySignIn = binding === 'account' && body.credentialKind === 'account_directory';
      response.writeHead(directorySignIn ? 200 : 403, { 'Content-Type': 'application/json' }).end(
        JSON.stringify(directorySignIn ? { success: true, token: 'fixture-directory' } : { error: 'not-eligible' }),
      );
      return;
    }
    if (request.url === '/account/redirect') {
      response.writeHead(502, { 'x-happier-home-client-certificate-status': '308', location: '/account/v1/features' }).end();
      return;
    }
    if (request.url === '/home/redirect') {
      response.writeHead(502, { 'x-happier-home-client-certificate-status': '307', location: '/home/v1/machines' }).end();
      return;
    }
    if (request.url === '/home/off-origin') {
      response.writeHead(502, { 'x-happier-home-client-certificate-status': '307', location: 'https://other.invalid:8443' }).end();
      return;
    }
    if (request.url === '/home/expired') {
      response.writeHead(502, { 'x-happier-home-client-certificate-failure': 'client_certificate_expired' }).end();
      return;
    }
    if (request.url === '/home/stream') {
      response.writeHead(200).write('partial');
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ path: request.url, binding }));
  });
  const socketServer = new Server(http, {
    path: '/home/v1/updates/',
    allowRequest: (request, callback) => callback(null, request.headers[admissionHeader] === homeCapability),
  });
  socketServer.engine.on('headers', (_headers, request) => {
    if (request.headers[admissionHeader] === homeCapability) seen.push(request.url ?? '');
  });
  let upgraded: string | undefined;
  socketServer.engine.on('connection', socket => {
    socket.once('upgrade', (transport: typeof socket.transport) => { upgraded = transport.name; });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const port = (http.address() as AddressInfo).port;
  native.prepareManagedHomeHttps.mockImplementation(async ({ reference }: { reference: string }) => reference === 'organization-managed-identity'
    ? { handle: homeHandle, port, capability: homeCapability }
    : { handle: 'account', port, capability: 'account-admission' });
  native.stopManagedHomeHttps.mockResolvedValue(undefined);
  const policy = (locked: boolean, lockHome = true) => resolveInstalledOrganizationPolicy({ file: { status: 'present', raw: JSON.stringify({
    schemaVersion: 4, organization: 'Example',
    home: { url: endpoint, locked: lockHome, clientCertificate: { reference: 'organization-managed-identity', locked } },
    accountService: { url: `${origin}/account`, locked: true, clientCertificate: { reference: 'managed-account-identity', locked: true } },
  }) } });
  const originalPolicy = configuration.organizationPolicy;
  const env = createEnvKeyScope(['NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'HAPPIER_DAEMON_STARTUP_SOURCE', 'HAPPIER_DAEMON_SERVICE_LABEL']);
  env.patch({ NO_PROXY: 'managed-home.invalid:8443', HTTPS_PROXY: 'https://user:test%40password@proxy.invalid',
    HAPPIER_DAEMON_STARTUP_SOURCE: 'manual', HAPPIER_DAEMON_SERVICE_LABEL: undefined });
  Object.defineProperty(configuration, 'organizationPolicy', { value: policy(true) });
  const { transport } = createMachineSocketTransport({
    serverUrl: endpoint, token: 'fixture-token', machineId: 'fixture-machine', transports: ['polling', 'websocket'], env: process.env,
  });
  try {
    homeHandle = 'trial';
    const savedFiles = { origin, certificatePath: 'stale-certificate', keyPath: 'stale-key' };
    await expect(prepareHomeCertificateTrial(endpoint, savedFiles)).rejects.toMatchObject({ code: 'client_certificate_unavailable' });
    const trial = await prepareHomeCertificateTrial(endpoint, savedFiles, { savedFiles: true });
    expect(await probeServerVersion(endpoint, trial?.fetch)).toEqual({ ok: true, url: `${endpoint}/health`, version: null });
    await trial?.close();
    expect(native.stopManagedHomeHttps).toHaveBeenCalledWith('trial');
    homeHandle = 'home';
    const discovery = await fetchWithConfiguredHomeTransport(`${endpoint}/v1/features?view=full`);
    expect(discovery.clone().url).toBe(`${endpoint}/v1/features?view=full`);
    expect(await discovery.json()).toEqual({ path: '/home/v1/features?view=full', binding: 'home' });
    const observation = await fetchHomeConnectionObservation(`${endpoint}/v1/features`);
    expect(await observation.json()).toEqual({ path: '/home/v1/features', binding: 'home' });
    expect(observation.url).toBe(`${endpoint}/v1/features`);
    const redirected = await credentialAxios.get(`${endpoint}/redirect`);
    expect(redirected.data).toEqual({ path: '/home/v1/machines', binding: 'home' });
    expect(redirected.request).toBeUndefined();
    expect(redirected.config.httpsAgent).toBeUndefined();
    const stream = await credentialAxios.get<NodeJS.ReadableStream>(`${endpoint}/v1/machines`, { responseType: 'stream' });
    expect(stream.data).not.toHaveProperty('req');
    let payload = '';
    for await (const chunk of stream.data) payload += String(chunk);
    expect(JSON.parse(payload)).toEqual({ path: '/home/v1/machines', binding: 'home' });
    const streamController = new AbortController();
    const { data: openStream } = await credentialAxios.get<NodeJS.ReadableStream>(`${endpoint}/stream`, {
      responseType: 'stream', signal: streamController.signal,
    });
    const streamError = once(openStream, 'error');
    streamController.abort();
    const [cancelled] = await streamError;
    expect(cancelled).toMatchObject({ code: 'ERR_CANCELED' });
    expect(Object.hasOwn(cancelled, 'request')).toBe(false);
    expect(Object.hasOwn(cancelled, 'config')).toBe(false);
    await expect(credentialAxios.get(`${endpoint}/off-origin`)).rejects.toMatchObject({ code: 'client_certificate_unavailable' });
    const refusedRedirect = await fetchWithConfiguredHomeTransport(`${endpoint}/off-origin`, { redirect: 'manual' });
    expect(refusedRedirect.status).toBe(307);
    await expect(fetchWithConfiguredHomeTransport(`${endpoint}/off-origin`, { redirect: 'error' })).rejects.toThrow();
    await expect(credentialAxios.get(`${endpoint}/expired`)).rejects.toMatchObject({ code: 'client_certificate_unavailable', reason: 'expired' });
    const { createAccountServiceTransportFetch } = await import('./resolveHomeTransportForUrl');
    const readCertificate = configuration.readHomeClientCertificateForUrl;
    const accountFetch = createAccountServiceTransportFetch({ endpoint: `${origin}/account`, recheck: true });
    Object.defineProperty(configuration, 'readHomeClientCertificateForUrl', {
      value: () => ({ origin, certificatePath: '/missing-client.pem', keyPath: '/missing-key.pem' }),
    });
    try {
      expect(await (await accountFetch(`${origin}/account/v1/features`)).json())
        .toEqual({ path: '/account/v1/features', binding: 'account' });
      expect((await accountServiceCredentialAxios.get(`${origin}/account/v1/features`)).data)
        .toEqual({ path: '/account/v1/features', binding: 'account' });
      expect(await (await fetchWithCredentialRedirectRefusal(`${origin}/account/redirect`, undefined, accountFetch)).json())
        .toEqual({ path: '/account/v1/features', binding: 'account' });
    } finally {
      Object.defineProperty(configuration, 'readHomeClientCertificateForUrl', { value: readCertificate });
    }
    await expect(authenticateCliAccountService({
      service: { endpoint: `${origin}/account`, canonicalServerUrl: origin, serverIdentityId: 'srv_managed_directory',
        advertisedMethods: { keyLoginAvailable: false, oauthProviderIds: [], preferredProvisionProviderId: null } },
      method: { kind: 'certificate', action: 'login', mode: 'keyless' },
    }, {
      request: (path, init) => accountFetch(`${origin}/account${path}`, init),
    })).resolves.toEqual({ kind: 'authenticated', credential: { token: 'fixture-directory' } });
    expect(await resolveConfiguredHomeTransportForUrl('https://managed-home.invalid:8444/home/v1/features')).toBeUndefined();
    const daemonHome = await prepareDaemonHomeIrohTransport({ runtime: null, profile: { serverUrl: endpoint } });
    await daemonHome.release();
    expect(daemonHome.carrier).toBe('standard');
    await transport.connect();
    await expect.poll(() => upgraded).toBe('websocket');
    expect(seen).toContainEqual(expect.stringContaining('transport=polling'));
    expect(seen).toContainEqual(expect.stringContaining('transport=websocket'));
    homeHandle = 'renewed';
    homeCapability = 'renewed-admission';
    expect(await (await fetchWithRecheckedHomeTransport(`${endpoint}/v1/features`)).json())
      .toEqual({ path: '/home/v1/features', binding: 'renewed' });
    expect(native.stopManagedHomeHttps).toHaveBeenCalledWith('home');
    expect(native.prepareManagedHomeHttps).toHaveBeenLastCalledWith(expect.objectContaining({
      origin, reference: 'organization-managed-identity', proxy: null, previousHandle: 'home',
    }));
    env.patch({ NO_PROXY: 'unrelated.invalid' });
    homeHandle = 'proxy';
    await fetchWithRecheckedHomeTransport(`${endpoint}/v1/features`).then(response => response.body?.cancel());
    expect(native.prepareManagedHomeHttps).toHaveBeenLastCalledWith({
      origin,
      reference: 'organization-managed-identity',
      proxy: { url: 'https://proxy.invalid/', authorization: 'Basic dXNlcjp0ZXN0QHBhc3N3b3Jk' },
    });
    Object.defineProperty(configuration, 'organizationPolicy', { value: policy(false) });
    expect(await resolveConfiguredHomeTransportForUrl(`${endpoint}/v1/features`)).toBeDefined();
    expect(await (await fetchWithRecheckedHomeTransport(`${endpoint}/v1/features`)).json())
      .toEqual({ path: '/home/v1/features', binding: 'renewed' });
    await withTempDir('happier-managed-route-profile-', async (happyHomeDir) => {
      const storage = createEnvKeyScope(['HAPPIER_HOME_DIR']);
      storage.patch({ HAPPIER_HOME_DIR: happyHomeDir });
      Object.defineProperty(configuration, 'organizationPolicy', { value: policy(false, false) });
      reloadConfiguration();
      try {
        const personalUrl = `${origin}/personal`;
        const clientCertificate = { origin, certificatePath: join(happyHomeDir, 'client.pem'), keyPath: join(happyHomeDir, 'key.pem') };
        const managed = await addServerProfile({ name: 'managed', serverUrl: endpoint, webappUrl: endpoint });
        const personal = await addServerProfile({ name: 'personal', serverUrl: personalUrl, webappUrl: personalUrl, clientCertificate });
        reloadConfiguration();
        const managedTarget = { serverId: managed.id, serverApiUrl: endpoint };
        const held = await runWithServerHttpBaseUrl(managedTarget, () => prepareConfiguredManagedCertificateForUrl(endpoint, 'home'));
        const beforeOtherProfile = native.prepareManagedHomeHttps.mock.calls.length;
        await runWithServerHttpBaseUrl({ serverId: personal.id, serverApiUrl: personalUrl }, async () => {
          expect(await prepareConfiguredManagedCertificateForUrl(personalUrl, 'home')).toBeUndefined();
        });
        await runWithServerHttpBaseUrl(managedTarget, async () => {
          expect(await (await fetchWithConfiguredHomeTransport(`${endpoint}/v1/features`)).json())
            .toEqual({ path: '/home/v1/features', binding: 'renewed' });
          const resumed = await prepareConfiguredManagedCertificateForUrl(endpoint, 'home');
          expect.soft(resumed === held).toBe(true);
        });
        expect(native.prepareManagedHomeHttps).toHaveBeenCalledTimes(beforeOtherProfile);
      } finally {
        storage.restore();
        Object.defineProperty(configuration, 'organizationPolicy', { value: policy(false) });
        reloadConfiguration();
      }
    });
  } finally {
    await transport.destroy();
    Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
    env.restore();
    retainManagedHomeHttpsRoute('home', () => false);
    retainManagedHomeHttpsRoute('accountService', () => false);
    await socketServer.close();
  }
});

const tokenFor = (subject: string) => `e30.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.signature`;

it('contacts the protected Directory with its own grant for connected Index and Design actions', async () => {
  const accountOrigin = 'https://managed-action-directory.invalid:8443';
  const homeOrigin = 'http://127.0.0.1:49163';
  const directoryId = 'srv_action_directory';
  const directoryAccountId = 'linked-directory-account';
  const directoryToken = tokenFor(directoryAccountId);
  const homeToken = tokenFor('home-requester');
  const service = { endpoint: accountOrigin, canonicalServerUrl: accountOrigin, serverIdentityId: directoryId,
    advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null } };
  const mintPath = COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1;
  const indexPath = '/v1/community-index/mine';
  const seen: string[] = [];
  const listener = createServer((request, response) => {
    if (request.headers[admissionHeader] !== 'directory-action-admission') {
      response.writeHead(403).end();
      return;
    }
    const pathname = request.url ?? '';
    seen.push(pathname);
    const payload = pathname === mintPath ? { token: 'fixture-publisher' } : pathname === indexPath ? { listings: [] }
      : { v: 1, accountId: directoryAccountId, encryptionMode: 'plain', displayName: null, avatar: null,
          linkedAuthenticationMethods: [] };
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  native.prepareManagedHomeHttps.mockResolvedValue({
    handle: 'directory-action', port: (listener.address() as AddressInfo).port, capability: 'directory-action-admission',
  });
  const originalPolicy = configuration.organizationPolicy;
  const policy = resolveInstalledOrganizationPolicy({ file: { status: 'present', raw: JSON.stringify({
    schemaVersion: 4, organization: 'Example',
    accountService: { url: accountOrigin, locked: true, clientCertificate: { reference: 'directory-action-identity', locked: true } },
  }) } });
  Object.defineProperty(configuration, 'organizationPolicy', { value: policy });
  const direct = globalThis.fetch;
  const unguarded: string[] = [];
  const boundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (resource, init) => {
    const url = new URL(resource instanceof Request ? resource.url : String(resource));
    if (url.origin === accountOrigin) {
      unguarded.push(url.pathname);
      return Response.json({ error: 'client_certificate_required' }, { status: 400 });
    }
    if (url.origin === homeOrigin && url.pathname === buildAccountDirectoryLinkHttpPathV1(directoryId)) {
      return Response.json({ v: 1, issuerSubjectId: directoryAccountId });
    }
    return await direct(resource, init);
  });
  try {
    await withTempDir('happier-managed-action-directory-', async happyHomeDir => {
      const session = createCliAccountServiceSessionOwner({ happyHomeDir });
      await session.selectService(service);
      await session.replaceCredential({ service, credential: { token: directoryToken, refreshCredential: 'fixture-directory-refresh' } });
      const requester = { accountId: 'home-requester', homeId: 'srv_action_home', endpoint: homeOrigin, token: homeToken };
      const index = await executeCliConnectedCommunityIndexPublisher({
        happyHomeDir, home: requester, requesterAccountId: requester.accountId,
        destination: { kind: 'account_service', endpoint: accountOrigin, serverIdentityId: directoryId, accountId: directoryAccountId },
        request: { method: 'GET', path: indexPath, body: undefined },
      });
      const store = createAccountArtifactStore({ credentials: { token: homeToken, encryption: null },
        getAccountEncryptionMode: async () => 'plain' });
      const design = await refreshCliDesignCloudPublication({
        artifactId: 'design-artifact', shareId: 'design-share', happyHomeDir, store, requester,
        destination: { endpoint: accountOrigin, serverIdentityId: directoryId, accountId: directoryAccountId },
      }).catch((error: unknown) => error);
      expect(unguarded).toEqual([]);
      expect(index).toEqual({ listings: [] });
      expect(design).toMatchObject({ errorCode: 'artifact_encryption_material_unavailable' });
      expect(seen).toEqual([mintPath, indexPath, ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1]);
    });
  } finally {
    boundary.mockRestore();
    Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
    retainManagedHomeHttpsRoute('accountService', () => false);
    await new Promise<void>(resolve => {
      listener.close(() => resolve());
      listener.closeAllConnections();
    });
  }
});
