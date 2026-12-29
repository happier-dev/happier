import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

const envScope = createEnvKeyScope([
  'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL',
  'HAPPIER_PUBLIC_SERVER_URL',
  'HAPPIER_WEBAPP_URL',
  'HAPPIER_HOME_DIR',
  'HAPPIER_ACTIVE_SERVER_ID',
]);

describe('configuration apiServerUrl', () => {
  afterEach(() => {
    envScope.restore();
    vi.resetModules();
  });

  it('uses the saved certificate association for an explicitly selected Home without a default profile', async () => {
    await withTempDir('happier-explicit-home-certificate-', async homeDir => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });
      vi.resetModules();
      const runtime = await import('./configuration');
      const { addServerProfile } = await import('./server/serverProfiles');
      const origin = 'https://home.example.test:8443';
      const binding = { origin, certificatePath: join(homeDir, 'machine.pem'), keyPath: join(homeDir, 'machine.key') };
      const profile = await addServerProfile({
        name: 'Certificate Home', serverUrl: `${origin}/home`, webappUrl: origin, clientCertificate: binding, use: false,
      });

      process.env.HAPPIER_SERVER_URL = `${origin}/home`;
      runtime.reloadConfiguration();

      expect(runtime.configuration.activeServerId).toBe(profile.id);
      expect(runtime.configuration.readHomeClientCertificateForUrl(origin)).toEqual(binding);

      // A pinned address that has no saved profile keeps the current other-origin policy.
      process.env.HAPPIER_SERVER_URL = 'https://unsaved.example.test';
      runtime.reloadConfiguration();
      expect(runtime.configuration.readHomeClientCertificateForUrl(origin)).toEqual(binding);
      expect(runtime.configuration.readHomeClientCertificateForUrl('https://home.example.test')).toBeUndefined();
      expect(runtime.configuration.readHomeClientCertificateForUrl('http://home.example.test:8443')).toBeUndefined();

      await addServerProfile({
        name: 'Second Certificate Home', serverUrl: `${origin}/another`, webappUrl: origin, use: false,
        clientCertificate: { ...binding, certificatePath: join(homeDir, 'another.pem') },
      });
      runtime.reloadConfiguration();
      expect(runtime.configuration.readHomeClientCertificateForUrl(origin)).toBeUndefined();

      // Removing the explicitly selected Home's certificate cannot borrow the other binding.
      const { setServerProfileClientCertificate } = await import('./server/serverProfiles');
      await setServerProfileClientCertificate({ serverId: profile.id, credential: null });
      process.env.HAPPIER_SERVER_URL = `${origin}/home`;
      runtime.reloadConfiguration();
      expect(runtime.configuration.activeServerId).toBe(profile.id);
      expect(runtime.configuration.readHomeClientCertificateForUrl(origin)).toBeUndefined();
    });
  });

  it('treats HAPPIER_PUBLIC_SERVER_URL as canonical serverUrl and uses HAPPIER_SERVER_URL for apiServerUrl when they differ', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:3005';
    process.env.HAPPIER_PUBLIC_SERVER_URL = 'https://my-stack.example.test';
    process.env.HAPPIER_WEBAPP_URL = 'https://app.happier.dev';

    vi.resetModules();
    const { configuration } = await import('./configuration');
    expect(configuration.serverUrl).toBe('https://my-stack.example.test');
    expect((configuration as any).apiServerUrl).toBe('http://127.0.0.1:3005');
    expect(configuration.webappUrl).toBe('https://app.happier.dev');
  });

  it('ignores a stale HAPPIER_LOCAL_SERVER_URL when HAPPIER_SERVER_URL already points at a local stack', async () => {
    process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:41845';
    process.env.HAPPIER_LOCAL_SERVER_URL = 'http://127.0.0.1:49597';
    delete process.env.HAPPIER_PUBLIC_SERVER_URL;
    process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:41845';

    vi.resetModules();
    const { configuration } = await import('./configuration');
    expect(configuration.serverUrl).toBe('http://127.0.0.1:41845');
    expect(configuration.apiServerUrl).toBe('http://127.0.0.1:41845');
    expect(configuration.webappUrl).toBe('http://127.0.0.1:41845');
  });
});
