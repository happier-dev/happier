import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { createEphemeralTlsServerFixture } from '../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { join } from 'node:path';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';

// Transform the real selection graph before per-test environment isolation.
await import('./serverSelection');

async function seedFocusedProfile() {
  const { setServerProfileEndpointsById } = await import('./serverProfiles');
  await setServerProfileEndpointsById({ id: 'focused-home', serverUrl: 'https://focused.example.test',
    webappUrl: 'https://focused.example.test', use: true });
}

describe('server selection flags', () => {
  const envKeys = [
    'HAPPIER_HOME_DIR',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'NO_PROXY',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);

  afterEach(() => {
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    vi.resetModules();
  });

  it('does not persist when --server-url is used (default)', async () => {
    await withTempDir('happier-cli-server-select-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { applyServerSelectionFromArgs } = await import('./serverSelection');
      const { getActiveServerProfile } = await import('./serverProfiles');
      const config = await import('@/configuration');

      await seedFocusedProfile();
      const remaining = await applyServerSelectionFromArgs(['--server-url', 'https://stack.example.test']);
      expect(remaining).toEqual([]);
      expect(config.configuration.serverUrl).toBe('https://stack.example.test');
      expect(config.configuration.webappUrl).toBe('https://stack.example.test');
      expect(process.env.HAPPIER_WEBAPP_URL).toBe('https://stack.example.test');
      expect((await getActiveServerProfile()).id).toBe('focused-home');
    });
  });

  it.each(['prefix', 'command'] as const)('retains a URL-only sign-in bound to the exact saved Home path (%s flags)', async (mode) => {
    await withTempDir('happier-cli-server-select-legacy-path-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { applyEphemeralServerSelectionFromPrefixArgs, applyServerSelectionFromArgs } = await import('./serverSelection');
      const { setServerProfileEndpointsById } = await import('./serverProfiles');
      const { readStoredCredentials, writeCredentialsTokenOnlyForServerId } = await import('@/persistence');
      const legacyId = 'env_38d98eea';
      const url = 'https://gw.example.test/a';
      await setServerProfileEndpointsById({ id: legacyId, serverUrl: url, webappUrl: url, use: false });
      await writeCredentialsTokenOnlyForServerId(legacyId, { token: 'home-a-token' });

      const apply = mode === 'prefix' ? applyEphemeralServerSelectionFromPrefixArgs : applyServerSelectionFromArgs;
      await apply(['--server-url', 'https://GW.example.test:443/a/']);
      expect((await readStoredCredentials())?.token).toBe('home-a-token');

      await apply(['--server-url', url, '--local-server-url', 'http://127.0.0.1:3005']);
      expect((await readStoredCredentials())?.token).toBe('home-a-token');

      await apply(['--server-url', 'https://gw.example.test/b']);
      expect(await readStoredCredentials()).toBeNull();
    });
  });

  it('supports --local-server-url to keep deep links canonical while using local API (no persist)', async () => {
    await withTempDir('happier-cli-server-select-local-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
      });

      vi.resetModules();
      const { applyServerSelectionFromArgs } = await import('./serverSelection');
      const config = await import('@/configuration');

      const remaining = await applyServerSelectionFromArgs([
        '--server-url',
        'https://stack.example.test',
        '--local-server-url',
        'http://127.0.0.1:53545',
      ]);
      expect(remaining).toEqual([]);
      expect(config.configuration.serverUrl).toBe('https://stack.example.test');
      expect((config.configuration as any).apiServerUrl).toBe('http://127.0.0.1:53545');
      expect(process.env.HAPPIER_PUBLIC_SERVER_URL).toBe('https://stack.example.test');
      expect(process.env.HAPPIER_SERVER_URL).toBe('http://127.0.0.1:53545');
      expect(process.env.HAPPIER_LOCAL_SERVER_URL).toBe('http://127.0.0.1:53545');
    });
  });

  it('persists a new server profile when --server-url is used with --persist', async () => {
    await withTempDir('happier-cli-server-select-persist-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { applyServerSelectionFromArgs } = await import('./serverSelection');
      const { getActiveServerProfile } = await import('./serverProfiles');
      const config = await import('@/configuration');

      const remaining = await applyServerSelectionFromArgs(['--server-url', 'https://stack.example.test', '--persist']);
      expect(remaining).toEqual([]);
      expect(config.configuration.serverUrl).toBe('https://stack.example.test');
      const active = await getActiveServerProfile();
      expect(active.serverUrl).toBe('https://stack.example.test');
      expect(active.webappUrl).toBe('https://stack.example.test');
      expect(config.configuration.webappUrl).toBe('https://stack.example.test');

      const settingsRaw = JSON.parse(readFileSync(join(homeDir, 'settings.json'), 'utf8'));
      expect(settingsRaw.schemaVersion).toBe(6);
      expect(settingsRaw.activeServerId).not.toBe('cloud');
    });
  });

  it('persists deterministic URL metadata without replacing the active profile while applying it ephemerally', async () => {
    await withTempDir('happier-cli-server-select-non-focusing-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { resolveServerSelectionFromArgs, applyResolvedServerSelectionNonFocusing } = await import('./serverSelection');
      const { getActiveServerProfile, listServerProfiles } = await import('./serverProfiles');
      const config = await import('@/configuration');
      await seedFocusedProfile();
      const before = await getActiveServerProfile();
      const resolution = await resolveServerSelectionFromArgs([
        '--server-url',
        'https://pending.example.test',
        '--persist',
      ]);
      expect(resolution.selection).not.toBeNull();

      const applied = await applyResolvedServerSelectionNonFocusing(resolution.selection!);

      expect((await getActiveServerProfile()).id).toBe(before.id);
      expect(applied.profileId).not.toBe(before.id);
      expect(config.configuration.serverUrl).toBe('https://pending.example.test');
      expect(config.configuration.activeServerId).toBe(applied.profileId);
      expect((await listServerProfiles()).some((profile) => profile.id === applied.profileId)).toBe(true);
    });
  });

  it('reuses an existing matching server profile when --server-url is used with --persist', async () => {
    await withTempDir('happier-cli-server-select-persist-existing-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile, getActiveServerProfile, listServerProfiles } = await import('./serverProfiles');
      await addServerProfile({
        name: 'company',
        serverUrl: 'https://stack.example.test',
        webappUrl: 'https://stack.example.test',
        use: true,
      });

      const before = await getActiveServerProfile();
      expect(before.id).not.toBe('cloud');

      const { applyServerSelectionFromArgs } = await import('./serverSelection');
      await applyServerSelectionFromArgs(['--server-url', 'https://stack.example.test', '--persist']);

      const after = await getActiveServerProfile();
      expect(after.id).toBe(before.id);
      const { configuration } = await import('@/configuration');
      expect(configuration.activeServerId).toBe(before.id);

      const profiles = await listServerProfiles();
      expect(profiles.filter((profile) => profile.serverUrl === 'https://stack.example.test')).toHaveLength(1);
    });
  });

  it.each([
    { certificateExists: true }, { certificateExists: false },
  ])('selects the saved Home on a URL probe with certificate present=$certificateExists', async ({ certificateExists }) => {
    const [server, client] = await Promise.all([
      createEphemeralTlsServerFixture(), createEphemeralTlsServerFixture({ usage: 'client' }),
    ]);
    const trusted = getCACertificates('default');
    const requests: boolean[] = [];
    const gateway = createServer({
      key: readFileSync(server.privateKeyPath),
      cert: readFileSync(server.leafCertificatePath),
      ca: readFileSync(client.caCertificatePath),
      requestCert: true,
      rejectUnauthorized: false,
    }, (request, response) => {
      const verified = request.socket instanceof TLSSocket && request.socket.authorized;
      requests.push(verified);
      if (!verified) {
        response.writeHead(400).end('Certificate required');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_certificate_home' } },
      }));
    });
    try {
      await withTempDir('happier-cli-server-select-certificate-', async homeDir => {
        await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
        const origin = `https://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
        setDefaultCACertificates([...trusted, readFileSync(server.caCertificatePath, 'utf8')]);
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
          NO_PROXY: '127.0.0.1' });
        vi.resetModules();
        const { reloadConfiguration } = await import('@/configuration');
        const { addServerProfile, adoptServerProfileHomeConnectionDescriptor, getActiveServerProfile } = await import('./serverProfiles');
        const { prepareServerSelectionFromArgs } = await import('./serverSelection');
        const saved = await addServerProfile({ name: 'Certificate Home', serverUrl: origin, webappUrl: origin,
          clientCertificate: { origin, certificatePath: client.leafCertificatePath, keyPath: client.privateKeyPath } });
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: saved.id, observation: 'exact',
          descriptor: { v: 1, revision: 1, homeServerIdentityId: 'srv_certificate_home', canonicalServerUrl: origin,
            endpoints: [{ kind: 'https', url: origin }] } });
        await seedFocusedProfile();
        reloadConfiguration();
        if (!certificateExists) unlinkSync(client.leafCertificatePath);

        expect(await prepareServerSelectionFromArgs(['--server-url', origin, '--persist'])).toMatchObject({ profileId: saved.id });
        expect(requests).toEqual(certificateExists ? [true] : []);
        expect((await getActiveServerProfile()).id).toBe('focused-home');
      });
    } finally {
      setDefaultCACertificates(trusted);
      gateway.closeAllConnections();
      await new Promise<void>(resolve => gateway.close(() => resolve()));
      await Promise.all([server, client].map(fixture => fixture.cleanup?.()));
    }
  });

  it('keeps the one saved Home when the same address and local address are given again', async () => {
    await withTempDir('happier-cli-server-select-same-local-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      vi.resetModules();
      const { reloadConfiguration } = await import('@/configuration');
      const { adoptServerProfileHomeConnectionDescriptor, getActiveServerProfile, listServerProfiles } = await import('./serverProfiles');
      const { applyServerSelectionFromArgs } = await import('./serverSelection');
      const serverUrl = 'https://home.example.test';
      const localServerUrl = 'http://127.0.0.1:19520';
      const requested: string[] = [];
      // The Home answers only at its local address.
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url) => {
        requested.push(String(url));
        if (!String(url).startsWith(localServerUrl)) throw new TypeError('fetch failed');
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } });
      }));
      const selectAsNewProcess = async (local: string) => {
        envScope.patch({ HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
        reloadConfiguration();
        await applyServerSelectionFromArgs(['--server-url', serverUrl, '--local-server-url', local, '--persist']);
        return (await getActiveServerProfile()).id;
      };
      try {
        const first = await selectAsNewProcess(localServerUrl);
        // What a successful sign-in saves.
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: first, observation: 'exact',
          descriptor: { v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: serverUrl, revision: 1,
            endpoints: [{ kind: 'https', url: serverUrl }] } });

        expect(await selectAsNewProcess(localServerUrl)).toBe(first);
        expect(await listServerProfiles()).toMatchObject([{ id: first, localServerUrl }]);

        // A local address this Home was never saved with does not get its sign-in.
        expect(await selectAsNewProcess('http://127.0.0.1:19521')).not.toBe(first);
        expect(requested.some((url) => url.startsWith('http://127.0.0.1:19521'))).toBe(false);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  // What composeHomeConnectionDescriptor (Server) publishes for a Home with an http address and a separate public
  // one: the http address is canonical, and only the public one is an endpoint.
  it.each([
    { name: 'the same local address', localServerUrl: 'https://home.tailnet.example.test:19520' },
    { name: 'no local address', localServerUrl: undefined },
  ])('keeps the one saved http Home with $name', async ({ localServerUrl }) => {
    const serverUrl = 'http://home-main.localhost:19500';
    const endpoints = [{ kind: 'https' as const, url: 'https://home.tailnet.example.test:19520' }];
    await withTempDir('happier-cli-server-select-http-home-', async (homeDir) => {
      const newProcess = { HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined };
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, ...newProcess });
      vi.resetModules();
      const { reloadConfiguration } = await import('@/configuration');
      const { adoptServerProfileHomeConnectionDescriptor, getActiveServerProfile, listServerProfiles } = await import('./serverProfiles');
      const { applyServerSelectionFromArgs } = await import('./serverSelection');
      const route = localServerUrl ?? serverUrl;
      let answeringHome: string | null = 'srv_home';
      const requested: string[] = [];
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url) => {
        requested.push(String(url));
        if (!answeringHome || !String(url).startsWith(route)) throw new TypeError('fetch failed');
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: answeringHome } } });
      }));
      const select = async (url: string) => {
        envScope.patch(newProcess);
        reloadConfiguration();
        await applyServerSelectionFromArgs(['--server-url', url,
          ...(localServerUrl ? ['--local-server-url', localServerUrl] : []), '--persist']);
        return (await getActiveServerProfile()).id;
      };
      try {
        const first = await select(serverUrl);
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: first, observation: 'exact',
          descriptor: { v: 1, homeServerIdentityId: 'srv_home', canonicalServerUrl: serverUrl, revision: 1, endpoints } });

        expect(await select(serverUrl)).toBe(first);
        expect(await listServerProfiles()).toHaveLength(1);

        // A Home that does not answer now stays the same entry, still signed in.
        const { readStoredCredentialsForServerId, writeCredentialsTokenOnlyForServerId } = await import('@/persistence');
        await writeCredentialsTokenOnlyForServerId(first, { token: 'fake-home-token' });
        answeringHome = null;
        expect(await select(serverUrl)).toBe(first);
        expect(await listServerProfiles()).toHaveLength(1);
        expect((await readStoredCredentialsForServerId(first))?.token).toBe('fake-home-token');

        // Another Home answering at the saved address does not get this entry.
        const { resetServerFeaturesClientForTests } = await import('@/features/serverFeaturesClient');
        resetServerFeaturesClientForTests();
        answeringHome = 'srv_other_home';
        expect(await select(serverUrl)).not.toBe(first);

        // Nor does an address the entry was not saved with, although the same Home would answer.
        const { useServerProfile } = await import('./serverProfiles');
        answeringHome = 'srv_home';
        await useServerProfile(first);
        requested.length = 0;
        expect(await select('http://home-other.localhost:19500')).not.toBe(first);
        expect(requested).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it('rejects --persist and --no-persist together', async () => {
    await withTempDir('happier-cli-server-select-both-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { applyServerSelectionFromArgs } = await import('./serverSelection');

      await expect(
        applyServerSelectionFromArgs(['--server-url', 'https://stack.example.test', '--persist', '--no-persist']),
      ).rejects.toThrow('Cannot use --persist and --no-persist together');
    });
  });

  it('supports ephemeral prefix server selection without persisting settings', async () => {
    await withTempDir('happier-cli-server-prefix-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();

      const { addServerProfile } = await import('./serverProfiles');
      await seedFocusedProfile();
      await addServerProfile({
        name: 'company',
        serverUrl: 'https://company.example.test',
        webappUrl: 'https://app.company.example.test',
        use: false,
      });

      const selectionMod: any = await import('./serverSelection');
      expect(typeof selectionMod.applyEphemeralServerSelectionFromPrefixArgs).toBe('function');

      const resolution = await selectionMod.applyEphemeralServerSelectionFromPrefixArgs(['--server', 'company', 'doctor']);
      expect(resolution.rest).toEqual(['doctor']);
      expect(resolution.selection).toMatchObject({
        activeServerId: 'company',
        application: { kind: 'ephemeralEnv' },
        homeTarget: { profileId: 'company', homeServerIdentityId: null },
      });

      const config = await import('@/configuration');
      expect(config.configuration.serverUrl).toBe('https://company.example.test');
      expect(config.configuration.webappUrl).toBe('https://app.company.example.test');

      const settingsRaw = JSON.parse(readFileSync(join(homeDir, 'settings.json'), 'utf8'));
      expect(settingsRaw.activeServerId).toBe('focused-home');
    });
  });

  it('sets active id for prefix profile selection despite a stale matching env id', async () => {
    await withTempDir('happier-cli-server-prefix-stale-env-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: 'stale-profile',
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();

      const { addServerProfile, getActiveServerProfile } = await import('./serverProfiles');
      await seedFocusedProfile();
      await addServerProfile({
        name: 'stale profile',
        serverUrl: 'https://company.example.test',
        webappUrl: 'https://stale.company.example.test',
        use: false,
      });
      await addServerProfile({
        name: 'company',
        serverUrl: 'https://company.example.test',
        webappUrl: 'https://app.company.example.test',
        use: false,
      });

      const { applyEphemeralServerSelectionFromPrefixArgs } = await import('./serverSelection');
      const resolution = await applyEphemeralServerSelectionFromPrefixArgs(['--server', 'company', 'doctor']);
      expect(resolution.rest).toEqual(['doctor']);

      const config = await import('@/configuration');
      expect(config.configuration.activeServerId).toBe('company');
      expect(config.configuration.serverUrl).toBe('https://company.example.test');
      expect(config.configuration.webappUrl).toBe('https://app.company.example.test');
      expect(process.env.HAPPIER_ACTIVE_SERVER_ID).toBe('company');
      expect((await getActiveServerProfile()).id).toBe('focused-home');
    });
  });

  it('does not persist selected profile when --server is combined with --no-persist', async () => {
    await withTempDir('happier-cli-server-select-profile-np-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile, getActiveServerProfile } = await import('./serverProfiles');
      await seedFocusedProfile();
      await addServerProfile({
        name: 'company',
        serverUrl: 'https://company.example.test',
        webappUrl: 'https://app.company.example.test',
        use: false,
      });

      const { applyServerSelectionFromArgs } = await import('./serverSelection');
      const config = await import('@/configuration');

      await applyServerSelectionFromArgs(['--server', 'company', '--no-persist']);

      expect(config.configuration.serverUrl).toBe('https://company.example.test');
      expect(config.configuration.webappUrl).toBe('https://app.company.example.test');
      expect(process.env.HAPPIER_SERVER_URL).toBe('https://company.example.test');
      expect(process.env.HAPPIER_WEBAPP_URL).toBe('https://app.company.example.test');
      expect((await getActiveServerProfile()).id).toBe('focused-home');
    });
  });

  it('sets active id for --server --no-persist despite a stale matching env id', async () => {
    await withTempDir('happier-cli-server-select-profile-np-stale-env-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: 'stale-profile',
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile, getActiveServerProfile } = await import('./serverProfiles');
      await seedFocusedProfile();
      await addServerProfile({
        name: 'stale profile',
        serverUrl: 'https://company.example.test',
        webappUrl: 'https://stale.company.example.test',
        use: false,
      });
      await addServerProfile({
        name: 'company',
        serverUrl: 'https://company.example.test',
        webappUrl: 'https://app.company.example.test',
        use: false,
      });

      const { applyServerSelectionFromArgs } = await import('./serverSelection');
      const config = await import('@/configuration');

      await applyServerSelectionFromArgs(['--server', 'company', '--no-persist']);

      expect(config.configuration.activeServerId).toBe('company');
      expect(config.configuration.serverUrl).toBe('https://company.example.test');
      expect(config.configuration.webappUrl).toBe('https://app.company.example.test');
      expect(process.env.HAPPIER_ACTIVE_SERVER_ID).toBe('company');
      expect((await getActiveServerProfile()).id).toBe('focused-home');
    });
  });

  it('rejects legacy --public-server-url with guidance to use --local-server-url', async () => {
    await withTempDir('happier-cli-server-select-legacy-public-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { applyServerSelectionFromArgs } = await import('./serverSelection');

      await expect(
        applyServerSelectionFromArgs([
          '--server-url',
          'http://127.0.0.1:53545',
          '--public-server-url',
          'https://stack.example.test',
        ]),
      ).rejects.toThrow(/--local-server-url/i);
    });
  });

  it('rejects legacy --public-server-url in prefix-only selection flags with guidance to use --local-server-url', async () => {
    await withTempDir('happier-cli-server-select-legacy-public-prefix-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { applyEphemeralServerSelectionFromPrefixArgs } = await import('./serverSelection');

      await expect(
        applyEphemeralServerSelectionFromPrefixArgs([
          '--public-server-url',
          'https://stack.example.test',
          'doctor',
        ]),
      ).rejects.toThrow(/--local-server-url/i);
    });
  });
});
