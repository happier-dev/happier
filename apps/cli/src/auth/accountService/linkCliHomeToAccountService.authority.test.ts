import { afterEach, describe, expect, it } from 'vitest';
import fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { FeaturesResponseSchema, type HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import {
  ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1,
  AccountDirectoryHomePutRequestV1Schema,
  AccountDirectoryHomePutResponseV1Schema,
  AccountDirectoryLinkPutRequestV1Schema,
  AccountDirectoryLinkPutResponseV1Schema,
  buildAccountDirectoryHomeHttpPathV1,
  buildAccountDirectoryLinkHttpPathV1,
} from '@happier-dev/protocol/auth/accountDirectory';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, AccountRefreshCredentialRequestV1Schema } from '@happier-dev/protocol/auth/refreshCredential';
import { ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { handleHomeCommand, type HomeCommandDeps } from '@/cli/commands/home';
import { configuration, reloadConfiguration } from '@/configuration';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';

import { resolveCliSelectedAccountServicePresentation } from './cliAccountServicePresentation';
import { createCliAccountServiceSessionOwner } from './cliAccountServiceSession';
import { runCliAccountServiceSetupEntry } from './cliAccountServiceSetupEntry';
import { linkCliHomeToAccountService } from './linkCliHomeToAccountService';

describe('Home publication with a saved Account Service', () => {
  const scope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
  const originalPolicy = configuration.organizationPolicy;
  afterEach(() => {
    Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
    scope.restore();
    reloadConfiguration();
  });

  it.each([
    { command: 'link-account', change: 'canonical_url', description: 'the service changes before Link' },
    { command: 'create', change: 'canonical_url', description: 'the service changes during Create' },
    { command: 'create --json', change: 'canonical_url', description: 'the service changes during JSON Create' },
    { command: 'create', change: 'saved_selection', description: 'the selected authority changes during Create' },
    { command: 'create', change: 'display_unavailable', description: 'the selected authority changes during Create after the display lookup fails' },
    { command: 'link-account', change: 'redirect', description: 'discovery returns a redirect' },
    { command: 'create --json', change: 'redirect', description: 'discovery redirects during JSON Create' },
    { command: 'create --json', change: 'renewal_redirect', description: 'renewal redirects during JSON Create' },
  ] as const)('preserves sign-in when $description', async ({ command, change }) => {
    const displayUnavailable = change === 'display_unavailable';
    const changesSavedSelection = change === 'saved_selection' || displayUnavailable;
    const redirectsRenewal = change === 'renewal_redirect';
    const refusedRenewals = redirectsRenewal ? 1 : 0;
    const createArgs = command === 'create --json' ? ['create', '--json'] : ['create'];
    await withTempDir('home-publication-authority-', async (happyHomeDir) => {
      scope.patch({ HAPPIER_HOME_DIR: happyHomeDir });
      reloadConfiguration();
      const service = fastify();
      const home = fastify();
      const issuerId = 'srv_accounts';
      const accountId = 'account-a';
      const homeServerIdentityId = 'srv_home';
      const homeToken = 'fixture-home-token';
      const credential = {
        token: `header.${Buffer.from(JSON.stringify({ sub: accountId, exp: 1 })).toString('base64url')}.signature`,
        refreshCredential: 'fixture-refresh',
      };
      const renewed = { token: 'fixture-renewed', refreshCredential: 'fixture-renewed-refresh' };
      const serviceActivity = { discovery: 0, renewal: 0, authenticated: 0 };
      let homeLinks = 0;
      let publishedHomes = 0;
      let canonicalServerUrl = '';
      let discoveryUnavailable = displayUnavailable;
      let redirectDiscoveryTo: string | undefined;
      let redirectRenewalTo: string | undefined;
      let redirectDestinationRequests = 0;
      let homeDescriptor: HomeConnectionDescriptorV1;
      service.get('/v1/features', async (request, reply) => {
        if (request.headers.authorization) return reply.code(403).send();
        serviceActivity.discovery++;
        if (discoveryUnavailable) return reply.code(503).send();
        if (redirectDiscoveryTo) return reply.redirect(redirectDiscoveryTo);
        return FeaturesResponseSchema.parse({
          features: {},
          capabilities: {
            server: { canonicalServerUrl },
            serverIdentity: { serverIdentityId: issuerId },
            accountDirectory: {
              version: 1, homeDirectory: true, homeEnrollment: true, deviceApproval: true,
              homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) },
            },
          },
        });
      });
      service.post(ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, async (request, reply) => {
        serviceActivity.renewal++;
        const body = AccountRefreshCredentialRequestV1Schema.safeParse(request.body);
        if (!body.success || body.data.refreshCredential !== credential.refreshCredential) {
          return reply.code(403).send();
        }
        if (redirectRenewalTo) return reply.code(307).header('location', redirectRenewalTo).send();
        return renewed;
      });
      const authenticate = async (request: FastifyRequest, reply: FastifyReply) => {
        serviceActivity.authenticated++;
        if (request.headers.authorization !== `Bearer ${renewed.token}`) return reply.code(403).send();
      };
      service.get(ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, { preHandler: authenticate }, async () => ({
        v: 1, accountId, encryptionMode: 'plain', displayName: null, avatar: null, linkedAuthenticationMethods: [],
      }));
      service.post(ACCOUNT_DIRECTORY_PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, { preHandler: authenticate }, async () => ({
        contentEncryptionMode: 'plain', recipients: [],
      }));
      service.put(buildAccountDirectoryHomeHttpPathV1(homeServerIdentityId), { preHandler: authenticate }, async (request) => {
        const { label, connectionDescriptor } = AccountDirectoryHomePutRequestV1Schema.parse(request.body);
        publishedHomes++;
        return AccountDirectoryHomePutResponseV1Schema.parse({
          v: 1, homeServerIdentityId, canonicalServerUrl: homeDescriptor.canonicalServerUrl,
          connectionDescriptor, label: { content: label.content, recipientEnvelope: null },
          preferred: false, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
        });
      });
      home.route({
        method: ['GET', 'POST'],
        url: '/redirect-destination',
        handler: async (_request, reply) => {
          redirectDestinationRequests++;
          return reply.code(404).send();
        },
      });
      home.get('/v1/features', async () => FeaturesResponseSchema.parse({
        features: {},
        capabilities: {
          server: { canonicalServerUrl: homeDescriptor.canonicalServerUrl },
          serverIdentity: { serverIdentityId: homeServerIdentityId },
        },
      }));
      home.put(buildAccountDirectoryLinkHttpPathV1(issuerId), async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${homeToken}`) return reply.code(403).send();
        const { relink: _relink, ...link } = AccountDirectoryLinkPutRequestV1Schema.parse(request.body);
        homeLinks++;
        return AccountDirectoryLinkPutResponseV1Schema.parse(link);
      });

      const output = captureConsoleLogAndMuteStdout();
      const originalExitCode = process.exitCode;
      try {
        const originalEndpoint = await service.listen({ host: '127.0.0.1', port: 0 });
        const homeOrigin = await home.listen({ host: '127.0.0.1', port: 0 });
        homeDescriptor = {
          v: 1, revision: 1, homeServerIdentityId, canonicalServerUrl: homeOrigin,
          endpoints: [{ kind: 'https', url: homeOrigin }],
        };
        Object.defineProperty(configuration, 'organizationPolicy', {
          value: parseOrganizationPolicyV1(JSON.stringify({
            schemaVersion: 1, organization: 'Example', accountService: { url: originalEndpoint, locked: true },
          })),
        });
        const { profile } = await adoptServerProfileHomeConnectionDescriptor({
          descriptor: homeDescriptor, observation: 'exact', suggestedName: 'Home A',
        });
        await writeStoredCredentialsForServerId(profile.id, { token: homeToken, encryption: null });
        const session = createCliAccountServiceSessionOwner({ happyHomeDir });
        const original = {
          endpoint: originalEndpoint,
          serverIdentityId: issuerId,
          canonicalServerUrl: originalEndpoint,
          advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null },
        };
        const replacement = { ...original, canonicalServerUrl: `${originalEndpoint}/other-mount` };
        await session.selectService(original);
        await session.replaceCredential({ service: original, credential });
        canonicalServerUrl = originalEndpoint;

        const changeService = async () => {
          discoveryUnavailable = false;
          if (change === 'redirect') {
            redirectDiscoveryTo = `${homeOrigin}/redirect-destination`;
            return;
          }
          if (redirectsRenewal) {
            redirectRenewalTo = `${homeOrigin}/redirect-destination`;
            return;
          }
          canonicalServerUrl = replacement.canonicalServerUrl;
          if (changesSavedSelection) {
            await session.selectService(replacement);
            await session.replaceCredential({ service: replacement, credential });
          }
        };
        const deps = (onCreate: () => Promise<void>): HomeCommandDeps => ({
          createRunner: () => { throw new Error('Expected local Home installation'); },
          resolvePath: (path) => path,
          isInteractiveTerminal: () => displayUnavailable,
          promptInput: async () => { throw new Error('Unexpected terminal prompt'); },
          sleep: async () => undefined,
          resolveDefaultChannel: () => 'stable',
          resolveSelectedAccountServicePresentation: resolveCliSelectedAccountServicePresentation,
          createPersonalHome: async () => {
            await onCreate();
            return { profileId: profile.id, homeServerIdentityId, canonicalServerUrl: homeOrigin, accountCreated: true };
          },
          reconcileCreatedHome: async () => undefined,
          linkAccount: linkCliHomeToAccountService,
        });

        if (command === 'link-account') {
          await changeService();
          const outcome = await handleHomeCommand(['link-account', '--home', homeServerIdentityId])
            .catch((error: unknown) => error);
          expect(serviceActivity).toEqual({ discovery: 1, renewal: 0, authenticated: 0 });
          if (change === 'redirect') {
            expect.soft(outcome).toMatchObject({ code: 'credential_request_redirect_refused' });
            await expect.soft(resolveCliSelectedAccountServicePresentation()).resolves.toEqual({
              displayName: null,
              selection: {
                endpoint: original.endpoint,
                serverIdentityId: original.serverIdentityId,
                canonicalServerUrl: original.canonicalServerUrl,
              },
            });
            const setup = await runCliAccountServiceSetupEntry({ stopAfter: 'sign_in' }).catch((error: unknown) => error);
            expect.soft(setup).toMatchObject({ code: 'credential_request_redirect_refused' });
            expect.soft(redirectDestinationRequests).toBe(0);
            expect(serviceActivity).toEqual({ discovery: 3, renewal: 0, authenticated: 0 });
          } else {
            expect(outcome).toMatchObject({ code: 'link_account_failed' });
          }
        } else {
          await handleHomeCommand(createArgs, deps(changeService));
          const discovery = changesSavedSelection || command === 'create --json' ? 1 : 2;
          expect.soft(serviceActivity).toEqual({ discovery, renewal: refusedRenewals, authenticated: 0 });
          if (command === 'create --json') {
            expect.soft(JSON.parse(output.logs.join('\n'))).toMatchObject({
              ok: true, kind: 'personal_home_create',
              data: {
                homeServerIdentityId,
                accountServiceLink: {
                  kind: 'failed',
                  ...(change === 'redirect' || redirectsRenewal
                    ? { refusal: { code: 'credential_request_redirect_refused', retryable: false } }
                    : {}),
                },
              },
            });
            expect(redirectDestinationRequests).toBe(0);
          } else {
            expect(output.logs.join('\n')).toContain('Personal Home ready');
          }
        }
        expect(homeLinks).toBe(0);
        expect(publishedHomes).toBe(0);
        expect(await session.readCredential(changesSavedSelection ? replacement : original)).toEqual(credential);

        canonicalServerUrl = originalEndpoint;
        redirectDiscoveryTo = undefined;
        redirectRenewalTo = undefined;
        if (changesSavedSelection) {
          await session.selectService(original);
          await session.replaceCredential({ service: original, credential });
        }
        if (command === 'link-account') {
          await handleHomeCommand(['link-account', '--home', homeServerIdentityId]);
        } else {
          await handleHomeCommand(createArgs, deps(async () => undefined));
        }
        expect(serviceActivity.renewal).toBe(refusedRenewals + 1);
        expect(homeLinks).toBe(1);
        expect(publishedHomes).toBe(1);
        expect(await session.readCredential(original)).toEqual(renewed);
      } finally {
        process.exitCode = originalExitCode;
        output.restore();
        await Promise.all([service.close(), home.close()]);
      }
    });
  });
});
