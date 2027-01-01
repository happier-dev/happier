import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountDirectory';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createCliAccountServiceSessionOwner } from './cliAccountServiceSession';
import { runCliAccountServiceSetupEntry } from './cliAccountServiceSetupEntry';

describe('organization Account Service setup admission', () => {
  const originalPolicy = configuration.organizationPolicy;
  const scope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
  let server: Server | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    server = undefined;
    Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
    scope.restore();
    reloadConfiguration();
  });

  it.each([false, true])('uses policy default and admits its endpoint when locked=%s', async (locked) => {
    await withTempDir('org-policy-account-entry-', async (homeDir) => {
      scope.patch({ HAPPIER_HOME_DIR: homeDir });
      reloadConfiguration();
      const requests: string[] = [];
      server = createServer((request, response) => {
        requests.push(request.url ?? '');
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end('{}');
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected loopback TCP address');
      const endpoint = `http://127.0.0.1:${address.port}`;
      Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({ schemaVersion: 1, organization: 'Example', accountService: { url: endpoint, locked } })) });
      expect(await runCliAccountServiceSetupEntry({})).toMatchObject({ kind: 'account_service_unavailable' });
      expect(requests).toContain('/v1/features');
    });
  });

  it('uses the policy sign-in preference and preserves the saved service after locked discovery is cancelled', async () => {
    await withTempDir('org-policy-account-method-', async (homeDir) => {
      scope.patch({ HAPPIER_HOME_DIR: homeDir });
      reloadConfiguration();
      const requests: string[] = [];
      let endpoint = '';
      const defaults = FeaturesResponseSchema.parse({ features: {}, capabilities: {} }).capabilities;
      server = createServer((request, response) => {
        requests.push(request.url ?? '');
        response.setHeader('content-type', 'application/json');
        if (request.url !== '/v1/features' && request.url !== '/other/v1/features') {
          response.writeHead(404).end('{}');
          return;
        }
        response.end(JSON.stringify({
          features: {},
          capabilities: {
            accountDirectory: {
              version: 1, homeDirectory: true, homeEnrollment: true, deviceApproval: true,
              homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) },
            },
            server: { canonicalServerUrl: endpoint },
            serverIdentity: { serverIdentityId: `srv_${'A'.repeat(43)}` },
            auth: {
              ...defaults.auth,
              methods: [
                { id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] },
                { id: 'google', actions: [{ id: 'login', enabled: true, mode: 'keyless' }], ui: { displayName: 'Google Workspace' } },
              ],
              keyChallenge: { v2: true },
            },
            oauth: { providers: { google: { configured: true, enabled: true } } },
          },
        }));
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected loopback TCP address');
      endpoint = `http://127.0.0.1:${address.port}`;
      const prompts: string[] = [];
      const promptInputFn = async (prompt: string) => {
        prompts.push(prompt);
        return 'x';
      };
      const setPreference = (signInMethod: string) => {
        const policy = parseOrganizationPolicyV1(JSON.stringify({
          schemaVersion: 4, organization: 'Example',
          accountService: { url: endpoint, locked: false, signInMethod },
        }));
        expect(policy.status).toBe('loaded');
        Object.defineProperty(configuration, 'organizationPolicy', { value: policy });
      };

      setPreference('google');
      expect(await runCliAccountServiceSetupEntry({ endpoint, promptInputFn })).toEqual({ kind: 'cancelled' });
      expect(prompts.at(-1)).toMatch(/Google Workspace[^\n]*organization/i);
      expect(prompts.at(-1)).toContain('Use an account key');

      expect(await runCliAccountServiceSetupEntry({ endpoint: endpoint + '/other', promptInputFn })).toEqual({ kind: 'cancelled' });
      expect(prompts.at(-1)).not.toMatch(/Google Workspace[^\n]*organization/i);

      setPreference('mtls');
      expect(await runCliAccountServiceSetupEntry({ endpoint, promptInputFn })).toEqual({ kind: 'cancelled' });
      expect(prompts.at(-1)).not.toMatch(/organization|certificate/i);
      expect(requests.every(path => path.includes('/features') || path.includes('/entry'))).toBe(true);

      const saved = {
        endpoint: 'https://saved-service.example.test',
        canonicalServerUrl: 'https://saved-service.example.test',
        serverIdentityId: 'srv_saved',
        advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null },
      };
      const savedCredential = { token: 'saved-service-credential' };
      const unlocked = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir, organizationPolicy: { status: 'absent' } });
      await unlocked.selectService(saved);
      await unlocked.replaceCredential({ service: saved, credential: savedCredential });
      Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 1, organization: 'Example', accountService: { url: endpoint, locked: true },
      })) });
      requests.length = 0;
      expect(await runCliAccountServiceSetupEntry({ promptInputFn })).toEqual({ kind: 'cancelled' });
      expect(requests).toContain('/v1/features');
      expect(requests.every(path => path.includes('/features') || path.includes('/entry'))).toBe(true);

      Object.defineProperty(configuration, 'organizationPolicy', { value: { status: 'absent' } });
      const reopened = createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
      await expect(reopened.readSelection()).resolves.toMatchObject({ endpoint: saved.endpoint });
      await expect(reopened.readCredential(saved)).resolves.toEqual(savedCredential);
    });
  });

  it.each([
    { locked: true, changed: 'identity' },
    { locked: true, changed: 'canonical URL' },
    { locked: false, changed: 'canonical URL' },
  ] as const)('preserves the saved authority when its $changed changes at the same address (locked=$locked)', async ({ locked, changed }) => {
    await withTempDir('org-policy-account-authority-', async (homeDir) => {
      scope.patch({ HAPPIER_HOME_DIR: homeDir });
      reloadConfiguration();
      const requests: string[] = [];
      const automatic = { methodId: 'company', action: 'login', mode: 'keyless' } as const;
      let endpoint = '';
      let replaced = false;
      const serverIdentityId = 'srv_saved_account_service';
      const observedIdentity = () => replaced && changed === 'identity' ? 'srv_replacement_account_service' : serverIdentityId;
      const observedCanonicalUrl = () => replaced && changed === 'canonical URL' ? endpoint + '/replacement' : endpoint + '/canonical';
      server = createServer((request, response) => {
        requests.push(request.url ?? '');
        response.setHeader('content-type', 'application/json');
        if (request.url === '/v1/features') {
          response.end(JSON.stringify({
            features: {},
            capabilities: {
              accountDirectory: {
                version: 1, homeDirectory: true, homeEnrollment: true, deviceApproval: true,
                homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) },
              },
              server: { canonicalServerUrl: observedCanonicalUrl() },
              serverIdentity: { serverIdentityId: observedIdentity() },
            },
          }));
        } else if (request.url === '/v1/auth/entry') {
          response.end(JSON.stringify({
            v: 1, scope: { kind: 'home' }, state: 'ready', autoRedirect: automatic,
            actions: [{
              ...automatic, kind: 'authenticate', origin: 'home', presentation: { displayName: 'Company', providerKind: 'oidc' },
            }],
          }));
        } else if (request.url === ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1) {
          response.end(JSON.stringify({
            v: 1, accountId: 'person', encryptionMode: 'plain', displayName: null, avatar: null, linkedAuthenticationMethods: [],
          }));
        } else {
          response.writeHead(404).end('{}');
        }
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected loopback TCP address');
      endpoint = 'http://127.0.0.1:' + address.port;
      Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 1, organization: 'Example', accountService: { url: endpoint + '/', locked },
      })) });
      const saved = { endpoint, serverIdentityId, canonicalServerUrl: observedCanonicalUrl() };
      const credential = { token: 'fixture-service-credential' };
      const reopen = () => createCliAccountServiceSessionOwner({ happyHomeDir: homeDir });
      const session = reopen();
      await session.selectService({
        ...saved, advertisedMethods: { keyLoginAvailable: false, oauthProviderIds: ['company'], preferredProvisionProviderId: null },
      });
      await session.replaceCredential({ service: saved, credential });
      let prompts = 0;
      const find = { promptInputFn: async () => { prompts++; return 'x'; } };
      const signIn = { ...find, stopAfter: 'sign_in' as const };

      await expect(runCliAccountServiceSetupEntry(signIn)).resolves.toEqual({ kind: 'signed_in', endpoint });
      expect(requests.splice(0)).toEqual(['/v1/features', '/v1/auth/entry', ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1]);

      replaced = true;
      await expect(runCliAccountServiceSetupEntry(find)).resolves.toEqual({ kind: 'identity_mismatch' });
      expect(requests.splice(0)).toEqual(['/v1/features']);
      expect(prompts).toBe(0);
      await expect(reopen().readSelection()).resolves.toEqual(saved);
      expect((await reopen().readCredential(saved))?.token === credential.token).toBe(true);

      replaced = false;
      await expect(runCliAccountServiceSetupEntry(signIn)).resolves.toEqual({ kind: 'signed_in', endpoint });
      expect(requests.splice(0)).toEqual(['/v1/features', '/v1/auth/entry', ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1]);

      await reopen().logout();
      replaced = true;
      await expect(runCliAccountServiceSetupEntry(find)).resolves.toEqual({ kind: 'identity_mismatch' });
      expect(requests.splice(0)).toEqual(['/v1/features']);
      expect(prompts).toBe(0);
      await expect(reopen().hasDeliberateSignOut(saved)).resolves.toBe(true);

      replaced = false;
      await expect(runCliAccountServiceSetupEntry(find)).resolves.toEqual({ kind: 'cancelled' });
      expect(requests.splice(0)).toEqual(['/v1/features', '/v1/auth/entry']);
      expect(prompts).toBe(1);

      replaced = true;
      await expect(runCliAccountServiceSetupEntry({ endpoint })).resolves.toEqual({ kind: 'cancelled' });
      await expect(reopen().readSelection()).resolves.toEqual({
        endpoint, serverIdentityId: observedIdentity(), canonicalServerUrl: observedCanonicalUrl(),
      });
    });
  });

  it('rejects a locked alternate endpoint and invalid policy before discovery', async () => {
    Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1('{"schemaVersion":1,"organization":"Example","accountService":{"url":"https://company.example","locked":true}}') });
    await expect(runCliAccountServiceSetupEntry({ endpoint: 'https://outside.example' })).rejects.toMatchObject({ code: 'organization_policy_locked' });
    Object.defineProperty(configuration, 'organizationPolicy', { value: { status: 'invalid', error: { path: '$', code: 'invalid_json' } } });
    await expect(runCliAccountServiceSetupEntry({})).rejects.toMatchObject({ code: 'organization_policy_invalid' });
  });
});
