import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import { runCliAccountServiceSetupEntry } from './cliAccountServiceSetupEntry';

const descriptor = {
  v: 1 as const,
  homeServerIdentityId: 'srv_setup_https_home',
  canonicalServerUrl: 'https://setup-home.example.test',
  revision: 1,
  endpoints: [{ kind: 'https' as const, url: 'https://setup-home.example.test' }],
};

describe('cliAccountServiceSetupEntry public features reuse (FO-FR-5)', () => {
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
            capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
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
});
