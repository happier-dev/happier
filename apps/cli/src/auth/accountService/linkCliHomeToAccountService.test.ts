import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import tweetnacl from 'tweetnacl';

import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { z } from 'zod';
import {
  ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1,
  ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1,
  AccountDirectoryHomePutRequestV1Schema,
  AccountDirectoryHomePutResponseV1Schema,
  AccountDirectoryLinkPutRequestV1Schema,
  AccountDirectoryLinkPutResponseV1Schema,
  buildAccountDirectoryHomeHttpPathV1,
  buildAccountDirectoryLinkHttpPathV1,
} from '@happier-dev/protocol/auth/accountDirectory';
import { ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { PrivateLabelStoredV1Schema, openPrivateLabelV1, projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import { CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import type { CliAccountServiceRestrictedCredential, CliAccountServiceSessionOwner } from './cliAccountServiceSession';
import { linkCliHomeToAccountService, unlinkCliHomeFromAccountService } from './linkCliHomeToAccountService';

const controller = vi.hoisted(() => ({ current: null as AbortController | null }));
const homeTransportFixture = vi.hoisted(() => ({ origin: 'https://home.example.test' }));
const closeRuntimeMock = vi.hoisted(() => vi.fn(async () => {}));
const fetchServerFeaturesSnapshotMock = vi.hoisted(() => vi.fn());
const readStoredCredentialsForServerIdMock = vi.hoisted(() => vi.fn(async (_serverId: string) => ({ token: 'home-token' })));
const sessionFixture = vi.hoisted(() => ({ reopened: null as CliAccountServiceSessionOwner | null }));
const readSelectionMock = vi.hoisted(() => vi.fn(async () => ({
  endpoint: 'https://accounts.example.test',
  serverIdentityId: 'srv_account_service',
  canonicalServerUrl: 'https://accounts.example.test',
})));
const readCredentialMock = vi.hoisted(() => vi.fn(async (): Promise<CliAccountServiceRestrictedCredential | null> =>
  ({ token: 'account-service-token' })));
const settleCredentialRefreshMock = vi.hoisted(() => vi.fn(async () => true));

const descriptor = {
  v: 1 as const,
  homeServerIdentityId: 'srv_home_a',
  canonicalServerUrl: 'https://home.example.test',
  revision: 1,
  endpoints: [{ kind: 'https' as const, url: 'https://home.example.test' }],
};

vi.mock('@happier-dev/cli-common/agents', () => ({
  resolveHappyHomeDirFromEnvironment: () => '/tmp/happier-test',
}));
vi.mock('@/auth/terminalAuthEnrollmentRuntime', () => ({
  acquireTerminalAuthEnrollmentRuntime: async () => ({
    ok: true,
    runtime: { runtimeOrigin: homeTransportFixture.origin },
    close: closeRuntimeMock,
  }),
}));
vi.mock('@/features/serverFeaturesClient', () => ({
  fetchServerFeaturesSnapshot: (input: unknown) => fetchServerFeaturesSnapshotMock(input),
}));
vi.mock('@/persistence', () => ({
  readStoredCredentialsForServerId: (input: string) => readStoredCredentialsForServerIdMock(input),
  readAccountE2eeCustody: (credential: Readonly<{ encryption?: unknown; accountE2eeCustody?: 'historical' }>) =>
    !credential.encryption ? 'absent' : credential.accountE2eeCustody === 'historical' ? 'historical' : 'active',
  readAccountE2eeCustodyForToken: async () => 'absent',
  // No Home is saved with a plain http address here.
  readSettingsSync: () => ({ servers: {} }),
}));
vi.mock('@/server/serverProfiles', () => ({
  getActiveServerProfile: async () => ({
    id: 'profile-home-a',
    name: 'Home A',
    serverUrl: descriptor.canonicalServerUrl,
    webappUrl: descriptor.canonicalServerUrl,
    homeConnectionDescriptor: descriptor,
    homeConnectionDescriptorAuthority: 'exact',
  }),
  getServerProfile: async () => ({
    id: 'profile-home-a',
    name: 'Home A',
    serverUrl: descriptor.canonicalServerUrl,
    webappUrl: descriptor.canonicalServerUrl,
    homeConnectionDescriptor: descriptor,
    homeConnectionDescriptorAuthority: 'exact',
  }),
}));
vi.mock('./cliAccountServiceSession', async (importOriginal) => ({
  ...await importOriginal<typeof import('./cliAccountServiceSession')>(),
  createCliAccountServiceSessionOwner: () => sessionFixture.reopened ?? ({
    readSelection: readSelectionMock,
    readCredential: readCredentialMock,
    settleCredentialRefresh: settleCredentialRefreshMock,
  }),
}));

describe('linkCliHomeToAccountService production adapter', () => {
  let census: FastifyInstance;
  let restoreCensus: () => void;
  beforeEach(() => {
    census = fastify();
    restoreCensus = installAxiosFastifyAdapter({ app: census, origin: 'https://accounts.example.test' });
  });
  afterEach(async () => { restoreCensus(); await census.close(); });

  beforeEach(() => {
    vi.clearAllMocks();
    homeTransportFixture.origin = descriptor.canonicalServerUrl;
    controller.current = new AbortController();
    fetchServerFeaturesSnapshotMock.mockResolvedValue({
      status: 'ready',
      features: {
        features: {},
        capabilities: {
          accountDirectory: {
            version: 1,
            homeDirectory: true,
            homeEnrollment: true,
            deviceApproval: true,
            homeLoginAssertion: {
              keyId: 'a'.repeat(64),
              publicKeyBase64Url: 'A'.repeat(2603),
            },
          },
          serverIdentity: { serverIdentityId: 'srv_account_service' },
          server: { canonicalServerUrl: 'https://accounts.example.test' },
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reopens a completed locked sign-in for status and Home linking through public features', async () => {
    const issuerId = 'srv_account_service';
    const issuerSubject = 'account-1';
    const serviceBearer = 'Bearer account-service-token';
    const { createCliAccountServiceSessionOwner } = await vi.importActual<typeof import('./cliAccountServiceSession')>('./cliAccountServiceSession');
    const { fetchServerFeaturesSnapshot } = await vi.importActual<typeof import('@/features/serverFeaturesClient')>('@/features/serverFeaturesClient');
    fetchServerFeaturesSnapshotMock.mockImplementationOnce(fetchServerFeaturesSnapshot);
    // Both participants listen over HTTP for this case. The real feature client chooses the projection.
    restoreCensus();
    const home = fastify();
    const homePath = buildAccountDirectoryLinkHttpPathV1(issuerId);
    let linked: ReturnType<typeof AccountDirectoryLinkPutResponseV1Schema.parse> | undefined;
    let published: ReturnType<typeof AccountDirectoryHomePutResponseV1Schema.parse> | undefined;
    home.put(homePath, async (request, reply) => {
      if (request.headers.authorization !== 'Bearer home-token') return reply.code(403).send();
      const { relink: _relink, ...link } = AccountDirectoryLinkPutRequestV1Schema.parse(request.body);
      linked = AccountDirectoryLinkPutResponseV1Schema.parse(link);
      return linked;
    });
    const authenticateService = async (request: FastifyRequest, reply: FastifyReply) => {
      if (request.headers.authorization !== serviceBearer) return reply.code(403).send();
    };
    census.get('/v1/features/authenticated', async (_request: FastifyRequest, reply: FastifyReply) => reply.code(403).send({ error: 'forbidden' }));
    census.get('/v1/features', async (request: FastifyRequest, reply: FastifyReply) => {
      if (request.headers.authorization) return reply.code(403).send({ error: 'forbidden' });
      return FeaturesResponseSchema.parse({
        features: {},
        accountServicePresentation: { v: 1, displayName: 'Company sign-in' },
        capabilities: {
        server: { canonicalServerUrl: request.protocol + '://' + request.host },
        accountDirectory: { version: 1, homeDirectory: true, homeEnrollment: true, deviceApproval: true,
          homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) } },
        serverIdentity: { serverIdentityId: issuerId },
      } });
    });
    census.get(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, { preHandler: authenticateService }, async () => ({
      v: 1, accountId: issuerSubject, encryptionMode: 'plain', displayName: null, avatar: null,
      linkedAuthenticationMethods: [],
    }));
    census.post(ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, { preHandler: authenticateService },
      async () => ({ contentEncryptionMode: 'plain', recipients: [] }));
    census.put(buildAccountDirectoryHomeHttpPathV1(descriptor.homeServerIdentityId), { preHandler: authenticateService }, async (request) => {
      const body = AccountDirectoryHomePutRequestV1Schema.parse(request.body);
      published = AccountDirectoryHomePutResponseV1Schema.parse({
        v: 1, homeServerIdentityId: descriptor.homeServerIdentityId,
        canonicalServerUrl: descriptor.canonicalServerUrl, connectionDescriptor: body.connectionDescriptor,
        label: { content: body.label.content, recipientEnvelope: null },
        preferred: false, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
      });
      return published;
    });
    census.get(ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1, { preHandler: authenticateService },
      async () => ({ v: 1, homes: published ? [published] : [], preferredHomeServerIdentityId: null }));
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-locked-account-service-'));
    try {
      const [serviceOrigin, homeOrigin] = await Promise.all([
        census.listen({ host: '127.0.0.1', port: 0 }), home.listen({ host: '127.0.0.1', port: 0 }),
      ]);
      homeTransportFixture.origin = homeOrigin;
      const selection = {
        endpoint: serviceOrigin, canonicalServerUrl: serviceOrigin, serverIdentityId: issuerId,
        advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null },
      };
      const saved = { ...selection, endpoint: 'https://other.example.test', canonicalServerUrl: 'https://other.example.test', serverIdentityId: 'srv_other' };
      const unlocked = createCliAccountServiceSessionOwner({ happyHomeDir, organizationPolicy: { status: 'absent' } });
      await unlocked.selectService(saved);
      await unlocked.replaceCredential({ service: saved, credential: { token: 'other-sign-in' } });
      const organizationPolicy = parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 1, organization: 'Company', accountService: { url: serviceOrigin, locked: true },
      }));
      const locked = createCliAccountServiceSessionOwner({ happyHomeDir, organizationPolicy });
      await locked.selectService(selection);
      await expect(locked.authenticate({
        service: selection, timeoutMs: 1000, acquireCredential: async () => ({ token: 'account-service-token' }),
      })).resolves.toMatchObject({ kind: 'authenticated' });
      sessionFixture.reopened = createCliAccountServiceSessionOwner({ happyHomeDir, organizationPolicy });

      const cliRoot = resolve(import.meta.dirname, '../../..');
      const status = await new Promise<{ code: string | number; stdout: string }>((complete) => {
        execFile(process.execPath, [
          '--conditions=happier-source', '--import', resolve(cliRoot, '../../packages/cli-common/registerSourceRuntime.mjs'),
          join(cliRoot, 'src/index.ts'), 'auth', 'service', 'status',
        ], {
          cwd: cliRoot,
          env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HAPPIER_HOME_DIR: happyHomeDir, HAPPIER_LOG_LEVEL: 'warn' },
        }, (error, stdout) => complete({ code: error?.code ?? (error ? 'interrupted' : 0), stdout }));
      });
      expect(status.code, 'status succeeds in a fresh CLI process').toBe(0);
      expect(status.stdout.includes('Selected sign-in service: Company sign-in'), 'status verifies the locked service').toBe(true);
      const authorization = { authorization: serviceBearer };
      expect((await fetch(serviceOrigin + '/v1/features')).status).toBe(200);
      expect((await fetch(serviceOrigin + '/v1/features/authenticated', { headers: authorization })).status).toBe(403);
      const result = await linkCliHomeToAccountService({ homeServerIdentityId: descriptor.homeServerIdentityId, relink: false });
      expect(result, 'public capability discovery permits the signed Home link').toEqual({
        kind: 'linked', homeServerIdentityId: descriptor.homeServerIdentityId,
      });
      expect(linked).toMatchObject({ issuerServerIdentityId: issuerId, issuerSubjectId: issuerSubject });
      const directory = await fetch(serviceOrigin + ACCOUNT_DIRECTORY_HOMES_HTTP_PATH_V1, { headers: authorization });
      expect(directory.status).toBe(200);
      expect(z.looseObject({ homes: z.array(z.unknown()) }).parse(await directory.json()).homes).toEqual([expect.objectContaining({ connectionDescriptor: descriptor })]);
    } finally {
      sessionFixture.reopened = null;
      await Promise.all([home.close(), rm(happyHomeDir, { recursive: true, force: true })]);
    }
  // Starting the CLI from source takes about a minute on a busy machine.
  }, 120_000);

  it.each([200, 302, 307])('settles an authenticated unlink (%s) without forwarding its bearer or body', async (status) => {
    let secondHopRequests = 0;
    let firstHopAuthenticated = false;
    let firstHopBodyReceived = false;
    let origin = '';
    const server = createServer(async (request, response) => {
      if (request.url === '/redirected') {
        secondHopRequests += 1;
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ v: 1, deleted: true, issuerServerIdentityId: 'srv_account_service' }));
        return;
      }
      firstHopAuthenticated = request.headers.authorization === 'Bearer home-token';
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      firstHopBodyReceived = JSON.parse(Buffer.concat(chunks).toString('utf8')).v === 1;
      response.writeHead(status, status === 200
        ? { 'Content-Type': 'application/json' }
        : { Location: `${origin.replace('127.0.0.1', '127.0.0.2')}/redirected` });
      response.end(JSON.stringify({ v: 1, deleted: true, issuerServerIdentityId: 'srv_account_service' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP test address');
    origin = `http://127.0.0.1:${address.port}`;
    // The transport boundary maps the fixture Home to this real HTTP listener.
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      realFetch(new URL(new URL(String(url)).pathname, origin), init));
    try {
      const result = unlinkCliHomeFromAccountService({ homeServerIdentityId: descriptor.homeServerIdentityId });
      if (status === 200) {
        await expect(result).resolves.toEqual({
          kind: 'unlinked', homeServerIdentityId: descriptor.homeServerIdentityId, issuerServerIdentityId: 'srv_account_service',
        });
      } else {
        await expect(result).rejects.toMatchObject({ code: 'credential_request_redirect_refused', retryable: false, status });
      }
      expect(firstHopAuthenticated).toBe(true);
      expect(firstHopBodyReceived).toBe(true);
      expect(secondHopRequests).toBe(0);
      expect(closeRuntimeMock).toHaveBeenCalledOnce();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('finishes Account Service publication when abort flips during the successful Home PUT', async () => {
    const requests: Array<{
      url: string;
      signal: RequestInit['signal'];
      authorization: string | null;
      body: unknown;
    }> = [];
    census.post('/v1/account-directory/private-labels/recipient-census', async request => {
      requests.push({ url: `https://accounts.example.test${request.url}`, signal: undefined,
        authorization: request.headers.authorization ?? null, body: request.body });
      return { contentEncryptionMode: 'plain', recipients: [] };
    });
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
      const url = String(urlInput);
      requests.push({
        url,
        signal: init?.signal,
        authorization: new Headers(init?.headers).get('Authorization'),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (url.endsWith('/v1/account-directory/me')) {
        return Response.json({
          v: 1,
          accountId: 'account-1',
          encryptionMode: 'plain',
          displayName: null,
          avatar: null,
          linkedAuthenticationMethods: [],
        });
      }
      if (url.includes('/v1/account/directory-links/')) {
        controller.current?.abort();
        return Response.json({
          v: 1,
          issuerServerIdentityId: 'srv_account_service',
          issuerSubjectId: 'account-1',
          issuerSigningKeyId: 'a'.repeat(64),
          issuerSigningPublicKeyBase64Url: 'A'.repeat(2603),
        });
      }
      return Response.json({
        v: 1,
        homeServerIdentityId: descriptor.homeServerIdentityId,
        canonicalServerUrl: descriptor.canonicalServerUrl,
        label: { content: { t: 'plain', v: 'Home A' }, recipientEnvelope: null },
        preferred: false,
        connectionDescriptor: descriptor,
        createdAtMs: 1_700_000_000_000,
        updatedAtMs: 1_700_000_000_001,
      });
    }));

    await expect(linkCliHomeToAccountService({
      homeServerIdentityId: descriptor.homeServerIdentityId,
      relink: false,
      signal: controller.current!.signal,
    })).resolves.toEqual({ kind: 'linked', homeServerIdentityId: descriptor.homeServerIdentityId });

    expect(requests.map((request) => request.url)).toEqual([
      'https://accounts.example.test/v1/account-directory/me',
      'https://home.example.test/v1/account/directory-links/srv_account_service',
      'https://accounts.example.test/v1/account-directory/private-labels/recipient-census',
      'https://accounts.example.test/v1/account-directory/homes/srv_home_a',
    ]);
    expect(requests[3]?.signal).toBeUndefined();
    expect(requests.map((request) => request.authorization)).toEqual([
      'Bearer account-service-token',
      'Bearer home-token',
      'Bearer account-service-token',
      'Bearer account-service-token',
    ]);
    expect(requests[2]?.body).toEqual({ owner: { kind: 'account', accountId: 'account-1' } });
    expect(requests[3]?.body).toEqual({
      v: 1,
      label: { content: { t: 'plain', v: 'Home A' }, recipients: [] },
      connectionDescriptor: descriptor,
    });
    expect(closeRuntimeMock).toHaveBeenCalledOnce();
  });

  it('renews an expired protected Account Service token before publishing a Home link', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const oldToken = ['header', Buffer.from(JSON.stringify({ sub: 'account-1', exp: nowSeconds - 60 })).toString('base64url'), 'signature'].join('.');
    const newToken = ['header', Buffer.from(JSON.stringify({ sub: 'account-1', exp: nowSeconds + 86_400 })).toString('base64url'), 'signature'].join('.');
    readCredentialMock.mockResolvedValueOnce({ token: oldToken, refreshCredential: 'old-refresh-credential' });
    census.post('/v1/account-directory/private-labels/recipient-census', async (request: FastifyRequest) => {
      expect(request.headers.authorization).toBe(`Bearer ${newToken}`);
      return { contentEncryptionMode: 'plain', recipients: [] };
    });
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
      const url = String(urlInput);
      seen.push(url);
      if (url.endsWith('/v1/auth/refresh-credential')) {
        expect(JSON.parse(String(init?.body))).toEqual({ refreshCredential: 'old-refresh-credential' });
        return Response.json({ token: newToken, refreshCredential: 'new-refresh-credential' });
      }
      if (new Headers(init?.headers).get('Authorization') === `Bearer ${oldToken}`) {
        return new Response(null, { status: 401 });
      }
      if (url.endsWith('/v1/account-directory/me')) {
        return Response.json({ v: 1, accountId: 'account-1', encryptionMode: 'plain', displayName: null, avatar: null, linkedAuthenticationMethods: [] });
      }
      if (url.includes('/v1/account/directory-links/')) {
        return Response.json({ v: 1, issuerServerIdentityId: 'srv_account_service', issuerSubjectId: 'account-1', issuerSigningKeyId: 'a'.repeat(64), issuerSigningPublicKeyBase64Url: 'A'.repeat(2603) });
      }
      return Response.json({
        v: 1, homeServerIdentityId: descriptor.homeServerIdentityId, canonicalServerUrl: descriptor.canonicalServerUrl,
        label: { content: { t: 'plain', v: 'Home A' }, recipientEnvelope: null }, preferred: false,
        connectionDescriptor: descriptor, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_001,
      });
    }));

    await expect(linkCliHomeToAccountService({ homeServerIdentityId: descriptor.homeServerIdentityId, relink: false }))
      .resolves.toEqual({ kind: 'linked', homeServerIdentityId: descriptor.homeServerIdentityId });
    expect(seen).toContain('https://accounts.example.test/v1/auth/refresh-credential');
    expect(settleCredentialRefreshMock).toHaveBeenCalledWith({
      previous: { token: oldToken, refreshCredential: 'old-refresh-credential' },
      service: expect.objectContaining({ serverIdentityId: 'srv_account_service' }),
      credential: { token: newToken, refreshCredential: 'new-refresh-credential' },
    });
  });

  it('keeps the saved sign-in to itself when another service answers at the saved address', async () => {
    const expired = Math.floor(Date.now() / 1000) - 60;
    readCredentialMock.mockResolvedValueOnce({
      token: ['header', Buffer.from(JSON.stringify({ sub: 'account-1', exp: expired })).toString('base64url'), 'signature'].join('.'),
      refreshCredential: 'saved-refresh-credential',
    });
    const other = await fetchServerFeaturesSnapshotMock();
    fetchServerFeaturesSnapshotMock.mockResolvedValueOnce({
      ...other,
      features: {
        ...other.features,
        capabilities: { ...other.features.capabilities, serverIdentity: { serverIdentityId: 'srv_other_service' } },
      },
    });
    const requests = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', requests);

    await expect(linkCliHomeToAccountService({ homeServerIdentityId: descriptor.homeServerIdentityId, relink: false }))
      .resolves.toEqual({ kind: 'failed' });
    expect(requests).not.toHaveBeenCalled();
    expect(settleCredentialRefreshMock).not.toHaveBeenCalled();
  });

  it('seals the Home name for the Account census before publishing its Directory row', async () => {
    const accountContentPrivateKey = new Uint8Array(32).fill(19);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(accountContentPrivateKey).publicKey;
    let published: unknown = null;
    const recoverySecret = new Uint8Array(32).fill(23);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(recoverySecret).publicKey, 'base64url');
    const facts = { homeId: 'srv_account_service', accountId: 'account-1', ed25519Pk, predecessorInstallations: [] };
    const proof: { enrollment?: AccountPqEnrollmentV1 } = {};
    await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret, randomBytes: tweetnacl.randomBytes,
        credentialIsCurrent: async () => true,
        mutate: async request => {
            if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
            const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
            proof.enrollment = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
            return { status: 'enrolled', enrollment: proof.enrollment };
        },
    });
    readCredentialMock.mockResolvedValueOnce({ token: 'account-service-token', accountContentPrivateKey, accountContentRoot: contentRoot });
    census.post('/v1/account-directory/private-labels/recipient-census', async (request: FastifyRequest) => {
      expect(request.query).toEqual({ recipient: 'seal' });
      return {
        contentEncryptionMode: 'e2ee',
        recipients: [{
          account: { kind: 'account', accountId: 'account-1', firstName: null, lastName: null, username: null, avatarUrl: null },
          readiness: {
            status: 'available',
            contentPublicKey: encodeBase64(recipientPublicKey),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey),
          },
          envelopeStatus: 'missing',
          signedXWingRecipient: proof.enrollment,
          recipientEd25519Pk: ed25519Pk,
        }],
      };
    });
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
      const url = String(urlInput);
      if (url.endsWith('/v1/account-directory/me')) {
        return Response.json({
          v: 1,
          accountId: 'account-1',
          encryptionMode: 'e2ee',
          displayName: null,
          avatar: null,
          linkedAuthenticationMethods: [],
        });
      }
      if (url.includes('/v1/account/directory-links/')) {
        return Response.json({
          v: 1,
          issuerServerIdentityId: 'srv_account_service',
          issuerSubjectId: 'account-1',
          issuerSigningKeyId: 'a'.repeat(64),
          issuerSigningPublicKeyBase64Url: 'A'.repeat(2603),
        });
      }
      published = JSON.parse(String(init?.body));
      const body = published as {
        label: { content: unknown; recipients: readonly [{ envelope: unknown }] };
      };
      return Response.json({
        v: 1,
        homeServerIdentityId: descriptor.homeServerIdentityId,
        canonicalServerUrl: descriptor.canonicalServerUrl,
        label: { content: body.label.content, recipientEnvelope: body.label.recipients[0].envelope },
        preferred: false,
        connectionDescriptor: descriptor,
        createdAtMs: 1_700_000_000_000,
        updatedAtMs: 1_700_000_000_001,
      });
    }));

    await expect(linkCliHomeToAccountService({
      homeServerIdentityId: descriptor.homeServerIdentityId,
      relink: false,
    })).resolves.toEqual({ kind: 'linked', homeServerIdentityId: descriptor.homeServerIdentityId });

    const label = PrivateLabelStoredV1Schema.parse((published as { label?: unknown } | null)?.label);
    expect(label.content.t).toBe('encrypted');
    expect(label.recipients.map(row => row.accountId)).toEqual(['account-1']);
    const envelope = decodeBase64(label.recipients[0]!.envelope.encryptedDataKey);
    {
      const kem = await loadXWingDraft11();
      const current = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
      expect(readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
      const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'private-label', recipient: current, kem });
      if (!dataKey) throw new Error('Expected the current Directory Account to open the label key');
      expect(openPrivateLabelV1({ label: projectPrivateLabelForRecipientV1({ stored: label, recipientAccountId: 'account-1' }),
        readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' }, dataKey,
        binding: { entity: 'account_directory_home', field: 'label', id: descriptor.homeServerIdentityId },
      })).toBe('Home A');
      dataKey.fill(0);
    }
    expect(JSON.stringify(published)).not.toContain('Home A');
  });

  it('refuses a Plain Directory mode while this Account Service credential retains an active key', async () => {
    readCredentialMock.mockResolvedValueOnce({
      token: 'account-service-token',
      accountContentPrivateKey: new Uint8Array(32).fill(31),
    });
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request) => {
      const url = String(urlInput);
      requests.push(url);
      if (url.endsWith('/v1/account-directory/me')) {
        return Response.json({
          v: 1,
          accountId: 'account-1',
          encryptionMode: 'plain',
          displayName: null,
          avatar: null,
          linkedAuthenticationMethods: [],
        });
      }
      throw new Error(`Unexpected Directory request: ${url}`);
    }));

    await expect(linkCliHomeToAccountService({
      homeServerIdentityId: descriptor.homeServerIdentityId,
      relink: false,
    })).resolves.toMatchObject({
      kind: 'failed',
      refusal: expect.any(CliAccountModeDowngradeUnverifiedError),
    });

    expect(requests).toEqual(['https://accounts.example.test/v1/account-directory/me']);
    expect(closeRuntimeMock).not.toHaveBeenCalled();
  });

  it('revokes the selected service link on the Home with the Home credential only', async () => {
    const requests: Array<{ url: string; method: string | undefined; authorization: string | null; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (urlInput: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(urlInput),
        method: init?.method,
        authorization: new Headers(init?.headers).get('Authorization'),
        body: init?.body,
      });
      return Response.json({ v: 1, deleted: true, issuerServerIdentityId: 'srv_account_service' });
    }));

    await expect(unlinkCliHomeFromAccountService({
      homeServerIdentityId: descriptor.homeServerIdentityId,
      signal: controller.current!.signal,
    })).resolves.toEqual({
      kind: 'unlinked',
      homeServerIdentityId: descriptor.homeServerIdentityId,
      issuerServerIdentityId: 'srv_account_service',
    });

    expect(requests).toEqual([{
      url: 'https://home.example.test/v1/account/directory-links/srv_account_service',
      method: 'DELETE',
      authorization: 'Bearer home-token',
      body: JSON.stringify({ v: 1 }),
    }]);
    expect(readCredentialMock).not.toHaveBeenCalled();
    expect(fetchServerFeaturesSnapshotMock).not.toHaveBeenCalled();
    expect(closeRuntimeMock).toHaveBeenCalledOnce();
  });

  it('names the selected sign-in service when this CLI is not signed in to it', async () => {
    readCredentialMock.mockResolvedValueOnce(null);

    await expect(linkCliHomeToAccountService({
      homeServerIdentityId: descriptor.homeServerIdentityId,
      relink: false,
    })).resolves.toEqual({
      kind: 'unavailable',
      reason: 'account_service_credentials_unavailable',
      selectedEndpoint: 'https://accounts.example.test',
    });
    expect(fetchServerFeaturesSnapshotMock).not.toHaveBeenCalled();
  });

  it('fails closed before credential or network use when the selected Account Service changed after confirmation', async () => {
    readSelectionMock.mockResolvedValueOnce({
      endpoint: 'https://other-accounts.example.test',
      serverIdentityId: 'srv_other_account_service',
      canonicalServerUrl: 'https://other-accounts.example.test',
    });

    await expect(linkCliHomeToAccountService({
      homeServerIdentityId: descriptor.homeServerIdentityId,
      relink: false,
      expectedAccountServiceSelection: {
        endpoint: 'https://accounts.example.test',
        serverIdentityId: 'srv_account_service',
        canonicalServerUrl: 'https://accounts.example.test',
      },
    })).resolves.toEqual({ kind: 'failed' });

    expect(readCredentialMock).not.toHaveBeenCalled();
    expect(fetchServerFeaturesSnapshotMock).not.toHaveBeenCalled();
  });
});
