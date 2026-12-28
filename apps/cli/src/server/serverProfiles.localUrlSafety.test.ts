import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

describe('serverProfiles localServerUrl safety', () => {
  const envKeys = ['HAPPIER_HOME_DIR'] as const;
  let envScope = createEnvKeyScope(envKeys);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    vi.resetModules();
  });

  it.each([
    ['http://home.local:3005', 'https://public.example.test'],
    ['http://127.0.0.1:3005', 'http://127.0.0.1:3005'],
  ])('keeps the application route when adding a Home at %s by descriptor', async (canonicalServerUrl, expectedUrl) => {
    await withTempDir('happier-cli-serverProfiles-descriptor-route-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir });
      const { adoptServerProfileHomeConnectionDescriptor, getServerProfile } = await import('./serverProfiles');
      const enteredUrl = 'https://public.example.test';
      const created = await adoptServerProfileHomeConnectionDescriptor({
        observation: 'exact',
        descriptor: { v: 1, revision: 1, homeServerIdentityId: 'srv_local_home', canonicalServerUrl,
          endpoints: [{ kind: 'https', url: enteredUrl }] },
      });
      const profile = await getServerProfile(created.profile.id);
      expect(profile).toMatchObject({ serverUrl: expectedUrl, homeConnectionDescriptor: { canonicalServerUrl } });
      const { readActiveServerFromSettingsFile } = await import('@/configuration/serverSelection');
      const addresses = readActiveServerFromSettingsFile(join(homeDir, 'settings.json'));
      expect(addresses?.servers[profile.id]?.pairingServerUrl).toBe(expectedUrl);
    });
  });

  it('does not treat remote http URL as localServerUrl when legacy publicServerUrl exists', async () => {
    await withTempDir('happier-cli-serverProfiles-local-safety-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir });

      writeFileSync(
        join(homeDir, 'settings.json'),
        JSON.stringify(
          {
            schemaVersion: 5,
            onboardingCompleted: true,
            activeServerId: 's1',
            servers: {
              s1: {
                id: 's1',
                name: 'selfhost',
                serverUrl: 'http://public.example.test',
                publicServerUrl: 'https://public.example.test',
                webappUrl: 'https://app.happier.dev',
                createdAt: 1,
                updatedAt: 1,
                lastUsedAt: 1,
              },
            },
            machineIdByServerId: {},
            machineIdConfirmedByServerByServerId: {},
            lastChangesCursorByServerIdByAccountId: {},
          },
          null,
          2,
        ),
        'utf8',
      );

      vi.resetModules();
      const { getServerProfile } = await import('./serverProfiles');
      const profile = await getServerProfile('s1');
      expect(profile.serverUrl).toBe('https://public.example.test');
      expect((profile as any).localServerUrl).toBeUndefined();
    });
  });
});
