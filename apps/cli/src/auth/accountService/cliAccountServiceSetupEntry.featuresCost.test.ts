import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import tweetnacl from 'tweetnacl';
import {
  createHomeCredentialDestinationDigestV1,
  encodeBase64,
  type AccountDirectoryHomeEntryV1,
} from '@happier-dev/protocol';
import {
  ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
  getHomeLoginAdmissionId,
  type HomeLoginAssertionV1,
} from '@happier-dev/protocol/auth/accountDirectory';
import { sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { sealHomeEnrollmentTokenOther } from '@happier-dev/protocol/crypto/homeEnrollmentTokenOther';
import { readHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import {
  createCliAccountServiceSessionOwner,
  type CliAccountServiceSelection,
} from './cliAccountServiceSession';
import { runCliAccountServiceSetupEntry } from './cliAccountServiceSetupEntry';

const descriptor = {
  v: 1 as const,
  homeServerIdentityId: 'srv_setup_https_home',
  canonicalServerUrl: 'https://setup-home.example.test',
  revision: 1,
  endpoints: [{ kind: 'https' as const, url: 'https://setup-home.example.test' }],
};

const accountService: CliAccountServiceSelection = {
  endpoint: 'https://accounts.example.test',
  canonicalServerUrl: 'https://accounts.example.test',
  serverIdentityId: 'srv_accounts_cost',
  advertisedMethods: {
    keyLoginAvailable: true,
    oauthProviderIds: [],
    preferredProvisionProviderId: null,
  },
};

const directoryHome: AccountDirectoryHomeEntryV1 = {
  v: 1,
  homeServerIdentityId: 'srv_directory_https_home',
  canonicalServerUrl: 'https://directory-home.example.test',
  label: { content: { t: 'plain', v: 'Directory Home' }, recipientEnvelope: null },
  preferred: true,
  connectionDescriptor: {
    v: 1,
    homeServerIdentityId: 'srv_directory_https_home',
    canonicalServerUrl: 'https://directory-home.example.test',
    revision: 1,
    endpoints: [{ kind: 'https', url: 'https://directory-home.example.test' }],
  },
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_005_000,
};

describe('cliAccountServiceSetupEntry public features reuse (FO-FR-5 / FO-FR-13)', () => {
  const env = createEnvKeyScope([
    'HAPPIER_HOME_DIR',
    'HAPPIER_SERVER_URL',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
  ]);

  afterEach(() => {
    env.restore();
    reloadConfiguration();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('reuses acquired.publicFeaturesSnapshot on first-contact HTTPS setup entry without a duplicate GET /v1/features', async () => {
    await withTempDir('happier-setup-features-cost-', async (homeDir) => {
      env.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
      });
      reloadConfiguration();

      let publicFeatureReads = 0;
      let authEntryReads = 0;
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url) => {
        const href = String(url);
        if (href.endsWith('/v1/features')) {
          publicFeatureReads += 1;
          return new Response(JSON.stringify({
            features: { signInService: { mode: 'self' } },
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
            homeConnectionDescriptor: descriptor,
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (href.includes('/v1/auth/entry')) {
          authEntryReads += 1;
          return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
        }
        return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
      }));

      const result = await runCliAccountServiceSetupEntry({
        context: {
          kind: 'explicit',
          target: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' },
        },
        timeoutMs: 5_000,
      });

      expect(result.kind).toBe('account_service_unavailable');
      expect(authEntryReads).toBe(1);
      expect(publicFeatureReads).toBe(1);
    });
  });

  it('reuses transport.publicFeaturesSnapshot during Directory Home enrollment while keeping the required authenticated features read', async () => {
    await withTempDir('happier-directory-features-cost-', async (homeDir) => {
      env.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
      });
      reloadConfiguration();

      const nowMs = Date.now();
      const defaultAuth = FeaturesResponseSchema.parse({ features: {}, capabilities: {} }).capabilities.auth;
      const session = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
      await session.selectService(accountService);
      await session.replaceCredential({
        service: accountService,
        credential: { token: 'account-service-token' },
      });

      let homePublicFeatureReads = 0;
      const homeAuthenticatedFeatureBearers: (string | null)[] = [];
      let requesterPublicKeyBase64 = '';
      const boundaryRequests: string[] = [];

      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (urlInput, init) => {
        const href = String(urlInput);
        const parsed = new URL(href);
        boundaryRequests.push(`${init?.method ?? 'GET'} ${parsed.origin}${parsed.pathname}`);
        if (parsed.origin === accountService.endpoint) {
          if (parsed.pathname === '/v1/features' || parsed.pathname === '/v1/features/authenticated') {
            return Response.json({
              features: {},
              capabilities: {
                accountDirectory: {
                  version: 1,
                  homeDirectory: true,
                  homeEnrollment: true,
                  deviceApproval: true,
                  homeLoginAssertion: {
                    keyId: 'a'.repeat(64),
                    publicKeyBase64Url: 'A'.repeat(43),
                  },
                },
                server: { canonicalServerUrl: accountService.canonicalServerUrl },
                ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: accountService.serverIdentityId },
                auth: {
                  ...defaultAuth,
                  methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }],
                  keyChallenge: { ...defaultAuth.keyChallenge, v2: true },
                },
                oauth: { providers: {} },
              },
            });
          }
          if (parsed.pathname === '/v1/account-directory/me') {
            return Response.json({
              v: 1,
              accountId: 'account-1',
              encryptionMode: 'plain',
              displayName: null,
              avatar: null,
              linkedAuthenticationMethods: [],
            });
          }
          if (parsed.pathname === '/v1/account-directory/homes') {
            return Response.json({
              v: 1,
              homes: [directoryHome],
              preferredHomeServerIdentityId: directoryHome.homeServerIdentityId,
            });
          }
          if (parsed.pathname === `/v1/account-directory/homes/${directoryHome.homeServerIdentityId}/login-assertion`) {
            const body = JSON.parse(String(init?.body)) as { clientBoxPublicKeyBase64: string };
            requesterPublicKeyBase64 = body.clientBoxPublicKeyBase64;
            return Response.json({
              v: 1,
              purpose: 'happier.home-login',
              issuerServerIdentityId: accountService.serverIdentityId,
              issuerSubjectId: 'account-1',
              audienceHomeServerIdentityId: directoryHome.homeServerIdentityId,
              credentialDestinationDigestBase64Url: createHomeCredentialDestinationDigestV1(directoryHome.connectionDescriptor),
              clientBoxPublicKeyBase64: requesterPublicKeyBase64,
              issuedAtMs: nowMs,
              expiresAtMs: nowMs + 120_000,
              keyId: 'a'.repeat(64),
              signatureBase64Url: 'A'.repeat(86),
            });
          }
        }
        if (parsed.origin === directoryHome.canonicalServerUrl) {
          if (parsed.pathname === '/v1/features') {
            homePublicFeatureReads += 1;
            return Response.json({
              features: {},
              capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: directoryHome.homeServerIdentityId } },
              homeConnectionDescriptor: directoryHome.connectionDescriptor,
            });
          }
          if (parsed.pathname === '/v1/features/authenticated') {
            homeAuthenticatedFeatureBearers.push(new Headers(init?.headers).get('authorization'));
            return Response.json({
              features: {},
              capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: directoryHome.homeServerIdentityId } },
              homeConnectionDescriptor: directoryHome.connectionDescriptor,
            });
          }
          if (parsed.pathname === '/v1/auth/home-login') {
            const redemption = JSON.parse(String(init?.body)) as { assertion: HomeLoginAssertionV1; approvalId?: string };
            const recipient = readHomeEnrollmentTokenRecipient(requesterPublicKeyBase64);
            if (!recipient) throw new Error('Invalid CLI Home-login test requester key');
            const homeAccountId = 'account-1';
            const account = recipient.profile === 'xwing-other' ? { homeAccountId } : {};
            const plaintext = new TextEncoder().encode(JSON.stringify({ token: 'home-token' }));
            const envelope = recipient.profile === 'xwing-other'
              ? await sealHomeEnrollmentTokenOther({
                  purpose: 'home-directory-approval',
                  admission: {
                    homeId: directoryHome.homeServerIdentityId,
                    accountId: homeAccountId,
                    admissionId: getHomeLoginAdmissionId(redemption.assertion, redemption.approvalId),
                  },
                  plaintext,
                  maxPlaintextBytes: ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_CREDENTIAL_PLAINTEXT_BYTES,
                  recipientPublicKey: recipient.publicKey,
                  randomBytes: tweetnacl.randomBytes,
                })
              : sealBoxBundle({ plaintext, recipientPublicKey: recipient.publicKey, randomBytes: tweetnacl.randomBytes });
            return Response.json({
              v: 1,
              homeServerIdentityId: directoryHome.homeServerIdentityId,
              ...account,
              sealedHomeTokenBase64Url: encodeBase64(envelope, 'base64url'),
              issuedAtMs: nowMs + 1_000,
              expiresAtMs: nowMs + 30_000,
            });
          }
          if (parsed.pathname === '/v1/account/encryption') {
            return Response.json({ mode: 'plain', updatedAt: nowMs });
          }
        }
        return new Response(null, { status: 404 });
      }));

      const httpResult = (data: unknown, status = 200) => ({
        data, status, statusText: status === 200 ? 'OK' : 'Not Found', headers: {}, config: { headers: new AxiosHeaders() },
      });
      const homeOrigin = directoryHome.canonicalServerUrl;
      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        boundaryRequests.push(`GET ${url}`);
        if (url === `${homeOrigin}/v1/account/encryption`) return httpResult({ mode: 'plain', updatedAt: nowMs });
        if (url.startsWith(`${homeOrigin}/v1/machines/`)) {
          const response = httpResult({ error: 'not_found' }, 404);
          throw new AxiosError(response.statusText, AxiosError.ERR_BAD_REQUEST, response.config, undefined, response);
        }
        throw new Error(`Unexpected enrollment Axios GET: ${url}`);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        boundaryRequests.push(`POST ${url}`);
        if (url === `${homeOrigin}/v1/machines`) {
          const input = (body ?? {}) as Record<string, unknown>;
          return httpResult({
            machine: {
              id: input.id,
              managedMachineRef: null,
              metadata: input.metadata,
              dataEncryptionKey: input.dataEncryptionKey,
              metadataVersion: 0,
              daemonState: null,
              daemonStateVersion: 0,
              storageMode: 'plain',
            },
          });
        }
        throw new Error(`Unexpected enrollment Axios POST: ${url}`);
      });

      const continueMachineAndService = vi.fn(async () => ({ kind: 'continued' as const }));
      const result = await runCliAccountServiceSetupEntry({
        endpoint: accountService.endpoint,
        continueMachineAndService,
      });

      expect(result, boundaryRequests.join('\n')).toMatchObject({
        kind: 'home_entered',
        homeServerIdentityId: directoryHome.homeServerIdentityId,
      });
      expect(continueMachineAndService).toHaveBeenCalledTimes(1);
      expect(homeAuthenticatedFeatureBearers).toEqual(['Bearer home-token']);
      expect(homePublicFeatureReads).toBe(1);
    });
  });
});
