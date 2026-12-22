import { resolveInstalledOrganizationPolicy } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { expect, it, vi } from 'vitest';

import { runCliAccountServiceSetupEntry } from '@/auth/accountService/cliAccountServiceSetupEntry';
import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { configuration, reloadConfiguration } from '@/configuration';
import { prepareDaemonHomeIrohTransport } from '@/daemon/peer/iroh/daemonHomeIrohTransport';
import { addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { prepareHomeCertificateTrial, resolveConfiguredHomeTransportForUrl } from './resolveHomeTransportForUrl';

it('refuses a saved file identity for a locked managed certificate and preserves the same files for an unlocked selection', async () => {
  await withTempDir('managed-home-client-certificate-', async homeDir => {
    const identity = await createEphemeralTlsServerFixture({ usage: 'client' });
    const originalPolicy = configuration.organizationPolicy;
    const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
      'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL',
      'HAPPIER_DAEMON_STARTUP_SOURCE', 'HAPPIER_DAEMON_SERVICE_LABEL']);
    const origin = 'https://127.0.0.1:1';
    const installPolicy = (locked: boolean, scope: 'home' | 'accountService' = 'home') => {
      const policy = resolveInstalledOrganizationPolicy({ file: { status: 'present', raw: JSON.stringify({
        schemaVersion: 4, organization: 'Example',
        [scope]: { url: `${origin}/home`, locked: true, clientCertificate: { reference: 'organization-managed-identity', locked } },
      }) } });
      expect(policy.status).toBe('loaded');
      Object.defineProperty(configuration, 'organizationPolicy', { value: policy });
    };
    try {
      scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      const profile = await addServerProfile({
        name: 'Organization Home',
        serverUrl: `${origin}/home`,
        webappUrl: `${origin}/home`,
        use: true,
        clientCertificate: { origin, certificatePath: identity.leafCertificatePath, keyPath: identity.privateKeyPath },
      });
      reloadConfiguration();

      installPolicy(false);
      expect(await resolveConfiguredHomeTransportForUrl(`${origin}/home/v1/features`)).toBeDefined();
      installPolicy(true);
      await expect(resolveConfiguredHomeTransportForUrl(`${origin}/home/v1/features`)).rejects.toMatchObject({
        code: 'client_certificate_unavailable', reason: 'managed_identity_unavailable',
      });
      const trial = prepareHomeCertificateTrial(`${origin}/home`, profile.clientCertificate).then(async transport => {
        await transport?.close();
        return 'prepared';
      });
      await expect(trial).rejects.toMatchObject({
        code: 'client_certificate_unavailable', reason: 'managed_identity_unavailable',
      });
      const probe = vi.fn(async () => ({ status: 'ready' as const }));
      const publishRuntimeOrigin = vi.fn(() => () => {});
      const observeUnavailable = vi.fn<(probe: ReadinessProbeResult) => void>();
      for (const startupSource of ['background-service', 'self-restart']) {
        scope.patch({ HAPPIER_DAEMON_STARTUP_SOURCE: startupSource, HAPPIER_DAEMON_SERVICE_LABEL: 'example.service' });
        await expect(prepareDaemonHomeIrohTransport({ runtime: null, profile,
          probe, publishRuntimeOrigin, observeUnavailable,
        })).rejects.toMatchObject({ probe: {
          failure: { code: 'client_certificate_unavailable', reason: 'managed_identity_unavailable', retryable: false },
        } });
      }
      scope.patch({ HAPPIER_DAEMON_STARTUP_SOURCE: undefined, HAPPIER_DAEMON_SERVICE_LABEL: undefined });
      expect(observeUnavailable).toHaveBeenCalledWith(expect.objectContaining({
        failure: { code: 'client_certificate_unavailable', reason: 'managed_identity_unavailable', retryable: false },
      }));
      expect(probe).not.toHaveBeenCalled();
      expect(publishRuntimeOrigin).not.toHaveBeenCalled();
      expect(await resolveConfiguredHomeTransportForUrl('https://127.0.0.1:2/home/v1/features')).toBeUndefined();
      installPolicy(true, 'accountService');
      expect(await resolveConfiguredHomeTransportForUrl(`${origin}/home/v1/features`)).toBeDefined();
      await expect(runCliAccountServiceSetupEntry({ endpoint: `${origin}/home` })).rejects.toMatchObject({
        code: 'client_certificate_unavailable', reason: 'managed_identity_unavailable',
      });
    } finally {
      Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
      scope.restore();
      reloadConfiguration();
      await identity.cleanup();
    }
  });
});
