import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { withTempDir } from '@/testkit/fs/tempDir';

describe('server profile observations', () => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
  afterEach(() => {
    env.restore();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('reopens and refreshes an exact record behind an HTTPS proxy at the saved HTTPS address', async () => {
    await withTempDir('happier-profile-https-proxy-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      const proxy = 'https://proxy.example.test';
      const profile = await (await import('./serverProfiles')).addServerProfile({
        name: 'Proxy Home', serverUrl: proxy, webappUrl: proxy, use: true,
      });
      const first: HomeConnectionDescriptorV1 = {
        v: 1, homeServerIdentityId: 'srv_behind_proxy', canonicalServerUrl: 'http://home.local:3005',
        revision: 1, endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
      };
      const second: HomeConnectionDescriptorV1 = { ...first, revision: 2,
        endpoints: [...first.endpoints, { kind: 'https', url: 'https://announced.example.test' }] };
      const fromFeatures = (descriptor: HomeConnectionDescriptorV1) => FeaturesResponseSchema.parse({
        features: {},
        homeConnectionDescriptor: { ...descriptor, laterField: true,
          endpoints: descriptor.endpoints.map(endpoint => ({ ...endpoint, laterHint: true })) },
      }).homeConnectionDescriptor!;
      for (const descriptor of [first, second]) {
        vi.resetModules();
        const { adoptServerProfileHomeConnectionDescriptor } = await import('./serverProfiles');
        expect(await adoptServerProfileHomeConnectionDescriptor({
          expectedProfileId: profile.id, observation: 'exact', descriptor: descriptor === first ? descriptor : fromFeatures(descriptor),
        })).toMatchObject({ outcome: 'updated', profile: { serverUrl: proxy, homeConnectionDescriptor: descriptor } });
        expect(await adoptServerProfileHomeConnectionDescriptor({
          expectedProfileId: profile.id, observation: 'exact', descriptor: fromFeatures(descriptor),
        })).toMatchObject({ outcome: 'unchanged', profile: { serverUrl: proxy, homeConnectionDescriptor: descriptor } });
        vi.resetModules();
        const { listServerProfiles } = await import('./serverProfiles');
        expect(await listServerProfiles()).toContainEqual(expect.objectContaining({
          id: profile.id, serverUrl: proxy, homeConnectionDescriptor: descriptor,
        }));
        const { configuration } = await import('@/configuration');
        expect(configuration.apiServerUrl).toBe(proxy);
        const { resolveCurrentCliHomeTargetWithProfile } = await import('./homeTarget');
        expect(await resolveCurrentCliHomeTargetWithProfile()).toMatchObject({
          applicationUrl: proxy,
          target: { applicationUrl: proxy, canonicalAuthUrl: descriptor.canonicalServerUrl, descriptor },
        });
      }
    });
  });

  it('reopens the observed Tailscale address and loopback route after saving the first exact record', async () => {
    await withTempDir('happier-profile-tailscale-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { addServerProfile, adoptServerProfileHomeConnectionDescriptor, getServerProfile } = await import('./serverProfiles');
      const { recordServerProfileTailscaleServe } = await import('@/persistence');
      const localServerUrl = 'http://127.0.0.1:3005';
      const serverUrl = 'https://home.example.test';
      const profile = await addServerProfile({
        name: 'Tailscale Home', serverUrl: localServerUrl, webappUrl: localServerUrl, use: true,
      });
      await recordServerProfileTailscaleServe(profile.id, localServerUrl, serverUrl);
      const route = { serverUrl, localServerUrl };
      expect(await getServerProfile(profile.id)).toMatchObject(route);

      const descriptor: HomeConnectionDescriptorV1 = {
        v: 1, homeServerIdentityId: 'srv_tailscale', canonicalServerUrl: 'http://home.local:3005',
        revision: 1, endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
      };
      expect(await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor }))
        .toMatchObject({ outcome: 'updated', profile: { ...route, homeConnectionDescriptor: descriptor } });

      vi.resetModules();
      const reopened = await (await import('./serverProfiles')).getServerProfile(profile.id);
      expect(reopened).toMatchObject({ ...route, homeConnectionDescriptor: descriptor, homeConnectionDescriptorAuthority: 'exact' });
    });
  });

  it('keeps the existing HTTPS record even when the saved and advertised HTTPS addresses differ', async () => {
    await withTempDir('happier-profile-https-downgrade-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      const { addServerProfile, adoptServerProfileHomeConnectionDescriptor } = await import('./serverProfiles');
      const proxy = 'https://proxy.example.test';
      const profile = await addServerProfile({ name: 'Proxy Home', serverUrl: proxy, webappUrl: proxy, use: true });
      const previous: HomeConnectionDescriptorV1 = {
        v: 1, homeServerIdentityId: 'srv_known_https', canonicalServerUrl: 'https://home.example.test',
        revision: 1, endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
      };
      const observe = (descriptor: HomeConnectionDescriptorV1, observation: 'exact' | 'advisory') =>
        adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation, descriptor });
      await observe(previous, 'exact');
      const downgrade: HomeConnectionDescriptorV1 = { ...previous, revision: 2, canonicalServerUrl: 'http://home.local:3005' };
      for (const observation of ['advisory', 'exact'] as const) {
        expect(await observe(downgrade, observation)).toMatchObject({
          outcome: 'unchanged', profile: { serverUrl: previous.canonicalServerUrl, homeConnectionDescriptor: previous },
        });
      }
    });
  });

  it('imports the 0.2 timestamp once before retiring it from a settings publication', async () => {
    await withTempDir('happier-profile-predecessor-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      const path = join(homeDir, 'settings.json');
      // 0.2 persistence.ts Settings.servers and serverProfiles.ts coerceProfile.
      const predecessor = { schemaVersion: 6, onboardingCompleted: true, activeServerId: 'old', servers: {
        old: { id: 'old', name: 'old', serverUrl: 'https://old.example.test', webappUrl: 'https://old.example.test',
          createdAt: 1, updatedAt: 1, lastUsedAt: 123 },
      } };
      await writeFile(path, JSON.stringify(predecessor));
      const { updateSettings } = await import('@/persistence');
      await updateSettings(settings => ({ ...settings, restartSessionRunnersOnUpdate: true }));
      expect(JSON.parse(await readFile(path, 'utf8')).servers.old).not.toHaveProperty('lastUsedAt');
      vi.resetModules();
      expect((await (await import('./serverProfiles')).getServerProfile('old')).lastUsedAt).toBe(123);
      await writeFile(path, JSON.stringify({ ...predecessor, servers: {
        old: { ...predecessor.servers.old, lastUsedAt: 456 },
      } }));
      vi.resetModules();
      expect((await (await import('./serverProfiles')).getServerProfile('old')).lastUsedAt).toBe(123);
    });
  });

  it('reopens an older advisory descriptor offline after publishing preferences', async () => {
    await withTempDir('happier-profile-legacy-descriptor-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      const url = 'https://old.example.test';
      const descriptor = { v: 1, homeServerIdentityId: 'srv_observed', canonicalServerUrl: url,
        endpoints: [{ kind: 'https', url }], revision: 1 };
      const path = join(homeDir, 'settings.json');
      await writeFile(path, JSON.stringify({ schemaVersion: 6, onboardingCompleted: true, activeServerId: 'old', servers: {
        old: { id: 'old', name: 'Old Home', serverUrl: url, webappUrl: url, createdAt: 1, updatedAt: 1,
          homeConnectionDescriptor: descriptor, homeConnectionDescriptorAuthority: 'advisory' },
      } }));
      const { getActiveServerProfile, readKnownServerProfileHomeIdentityIdSync } = await import('./serverProfiles');
      expect(await getActiveServerProfile()).toMatchObject({ homeConnectionDescriptor: descriptor, homeConnectionDescriptorAuthority: 'advisory' });
      expect(readKnownServerProfileHomeIdentityIdSync('old')).toBeNull();
      const { updateSettings } = await import('@/persistence');
      await updateSettings(settings => ({ ...settings, restartSessionRunnersOnUpdate: true }));
      expect(JSON.parse(await readFile(path, 'utf8')).servers.old).not.toHaveProperty('homeConnectionDescriptor');
      vi.resetModules();
      expect(await (await import('./serverProfiles')).getActiveServerProfile()).toMatchObject({
        homeConnectionDescriptor: descriptor, homeConnectionDescriptorAuthority: 'advisory',
      });
    });
  });

  it('preserves deliberate selection and profile edit time, then retires removed usage', async () => {
    await withTempDir('happier-profile-removal-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      const profiles = await import('./serverProfiles');
      const options = { name: 'retired', serverUrl: 'https://retired.example.test', webappUrl: 'https://retired.example.test' };
      const first = await profiles.addServerProfile({ ...options, use: true });
      const other = await profiles.addServerProfile({ name: 'other', serverUrl: 'https://other.example.test', webappUrl: 'https://other.example.test', use: true });
      expect((await profiles.useServerProfile(first.id)).updatedAt).toBe(first.updatedAt);
      expect((await profiles.getActiveServerProfile()).id).toBe(first.id);
      const firstUsage = (await profiles.getServerProfile(first.id)).lastUsedAt;
      expect((await profiles.upsertServerProfileByUrl(options)).lastUsedAt).toBe(firstUsage);
      await profiles.useServerProfile(other.id);
      expect((await profiles.removeServerProfile(first.id)).removed.lastUsedAt).toBe(firstUsage);
      expect(JSON.parse(await readFile(join(homeDir, 'server-profile-observations.json'), 'utf8'))).not.toHaveProperty(first.id);
      expect((await profiles.addServerProfile(options)).lastUsedAt).toBe(0);
      expect((await profiles.getActiveServerProfile()).id).toBe(other.id);
    });
  });

  // F10: selecting a Home is a preference; the time it was used is device-local state.
  it.each(['use', 'add', 'upsert', 'descriptor', 'endpoints'] as const)(
    'persists %s usage outside settings and reads it after a fresh module load', async operation => {
      await withTempDir('happier-profile-observations-', async homeDir => {
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
          HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
        vi.resetModules();
        const profiles = await import('./serverProfiles');
        const options = { name: 'observed', serverUrl: 'https://observed.example.test', webappUrl: 'https://observed.example.test' };
        const created = await profiles.addServerProfile({ ...options, use: true });
        const settingsPath = join(homeDir, 'settings.json');
        const before = await readFile(settingsPath, 'utf8');
        const beforeStat = await stat(settingsPath);
        const now = Date.now() + 10_000;
        vi.spyOn(Date, 'now').mockReturnValue(now);
        const result = operation === 'use' ? await profiles.useServerProfile(created.id)
          : operation === 'add' ? await profiles.addServerProfile({ ...options, use: true })
          : operation === 'upsert' ? await profiles.upsertServerProfileByUrl({ ...options, use: true })
          : operation === 'endpoints' ? await profiles.setServerProfileEndpointsById({ ...options, id: created.id, use: true })
          : (await profiles.adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: created.id, use: true,
            observation: 'exact', descriptor: { v: 1, homeServerIdentityId: 'srv_observed', canonicalServerUrl: options.serverUrl,
              revision: 1, endpoints: [{ kind: 'https', url: options.serverUrl }] } })).profile;
        expect(result.lastUsedAt).toBe(now);
        const raw = JSON.parse(await readFile(settingsPath, 'utf8'));
        expect(raw.activeServerId).toBe(created.id);
        expect(raw.servers[created.id]).not.toHaveProperty('lastUsedAt');
        expect(await readFile(settingsPath, 'utf8')).toBe(before);
        expect((await stat(settingsPath)).mtimeMs).toBe(beforeStat.mtimeMs);
        vi.restoreAllMocks();
        vi.resetModules();
        expect((await (await import('./serverProfiles')).getServerProfile(created.id)).lastUsedAt).toBe(now);
      });
    },
  );
});
