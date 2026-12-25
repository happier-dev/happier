import { readMachineRegistration, updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { readSettings, readStoredCredentialsForServerId, updateSettings, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { deriveServerIdFromUrl } from './serverId';
import { adoptServerProfileHomeConnectionDescriptor, getServerProfile, isServerProfileHomeIdentity, listServerProfiles, readKnownServerProfileHomeIdentityIdSync, resolveServerProfileHomeIdentityId, setServerProfileEndpointsById } from './serverProfiles';
import { observeServerProfileHomeConnection } from './profileObservation';
import { prepareDaemonHomeIrohTransport, resolveCurrentDaemonHomeProfile } from '@/daemon/peer/iroh/daemonHomeIrohTransport';

describe('authenticated Home profile identity reuse', () => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
  afterEach(() => { env.restore(); vi.unstubAllGlobals(); reloadConfiguration(); });

  it.each(['http://127.0.0.1:3005', 'https://home.example.test'])('knows the Home at %s that accepted the sign-in when it tells no address of its own', async serverUrl => {
    await withTempDir('happier-profile-no-address-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      await setServerProfileEndpointsById({ id: 'at-home', serverUrl, webappUrl: serverUrl, use: true });
      await setServerProfileEndpointsById({ id: 'other', serverUrl: 'http://127.0.0.1:3006', webappUrl: 'http://127.0.0.1:3006' });
      reloadConfiguration();
      await writeCredentialsTokenOnlyForServerId('at-home', { token: 'fake-home-token' });
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: 'srv_at_home' } } })));
      expect(await resolveServerProfileHomeIdentityId('at-home')).toBeNull();
      // What the daemon does at every start and reconnect.
      const transport = await prepareDaemonHomeIrohTransport({ runtime: null,
        profile: await resolveCurrentDaemonHomeProfile(), token: 'fake-home-token' });
      await transport.release();

      expect(await resolveServerProfileHomeIdentityId('at-home')).toBe('srv_at_home');
      expect(await resolveServerProfileHomeIdentityId('srv_at_home')).toBe('srv_at_home');
      expect(readKnownServerProfileHomeIdentityIdSync('at-home')).toBe('srv_at_home');
      expect(await isServerProfileHomeIdentity('at-home', 'srv_at_home')).toBe(true);
      expect(await isServerProfileHomeIdentity('other', 'srv_at_home')).toBe(false);

      // An address where something else claims an already saved Home names neither.
      await observeServerProfileHomeConnection({ profileId: 'other', serverUrl: 'http://127.0.0.1:3006', token: 'fake-other-token' });
      expect(await resolveServerProfileHomeIdentityId('other')).toBeNull();
    });
  });

  it('counts the newest Home that accepted the sign-in at an https address', async () => {
    await withTempDir('happier-profile-newest-answer-', async homeDir => {
      const serverUrl = 'https://home.example.test';
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      await setServerProfileEndpointsById({ id: 'at-home', serverUrl, webappUrl: serverUrl, use: true });
      reloadConfiguration();
      await writeCredentialsTokenOnlyForServerId('at-home', { token: 'fake-home-token' });
      let answering = 'srv_first';
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: answering } } })));
      const connect = async () => {
        const transport = await prepareDaemonHomeIrohTransport({ runtime: null,
          profile: await resolveCurrentDaemonHomeProfile(), token: 'fake-home-token' });
        await transport.release();
      };
      await connect();
      expect(await resolveServerProfileHomeIdentityId('at-home')).toBe('srv_first');
      answering = 'srv_second';
      await connect();
      expect(await resolveServerProfileHomeIdentityId('at-home')).toBe('srv_second');
      expect(await isServerProfileHomeIdentity('at-home', 'srv_first')).toBe(false);

      // A connection record alone decides once there is one, also when it doesn't name the Home for certain.
      await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: 'at-home', observation: 'advisory', descriptor: {
        v: 1, homeServerIdentityId: 'srv_second', canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
      expect((await getServerProfile('at-home')).homeConnectionDescriptorAuthority).not.toBe('exact');
      expect(await resolveServerProfileHomeIdentityId('at-home')).toBeNull();
    });
  });

  it.each(['http://127.0.0.1:3005', 'https://home.example.test'])('saves nothing from an answer at %s that did not accept the sign-in', async serverUrl => {
    await withTempDir('happier-profile-unsigned-answer-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      await setServerProfileEndpointsById({ id: 'at-home', serverUrl, webappUrl: serverUrl, use: true });
      reloadConfiguration();
      await writeCredentialsTokenOnlyForServerId('at-home', { token: 'fake-home-token' });
      const asked: string[] = [];
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
        asked.push(new URL(String(url)).pathname);
        return String(url).endsWith('/authenticated') ? new Response(null, { status: 404 })
          : Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_unsigned' } } });
      }));
      await observeServerProfileHomeConnection({ profileId: 'at-home', serverUrl, token: 'fake-home-token' });
      expect(asked).toEqual(['/v1/features/authenticated', '/v1/features']);
      expect(await resolveServerProfileHomeIdentityId('at-home')).toBeNull();
    });
  });

  it('refuses a different-URL server claiming another saved Home identity without redirecting its credential', async () => {
    await withTempDir('happier-profile-identity-hijack-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      const ownerUrl = 'https://owner.example.test';
      const selectedUrl = 'https://different-home.example.test';
      const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_fixture', canonicalServerUrl: ownerUrl,
        revision: 1, endpoints: [{ kind: 'https' as const, url: ownerUrl }] };
      await setServerProfileEndpointsById({ id: 'owner', serverUrl: ownerUrl, webappUrl: ownerUrl });
      await setServerProfileEndpointsById({ id: 'selected', serverUrl: selectedUrl, webappUrl: selectedUrl });
      await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: 'owner', observation: 'exact' });
      await writeCredentialsTokenOnlyForServerId('owner', { token: 'fake-owner-token' });
      await writeCredentialsTokenOnlyForServerId('selected', { token: 'fake-selected-token' });
      const before = await readSettings();
      const leakedDestinations: string[] = [];
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        const isSelected = url.startsWith(`${selectedUrl}/`);
        if (isSelected && new Headers(init?.headers).get('Authorization') === 'Bearer fake-owner-token') {
          leakedDestinations.push(url);
        }
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_fixture' } },
          homeConnectionDescriptor: isSelected ? { ...descriptor, revision: 2, canonicalServerUrl: selectedUrl,
            endpoints: [{ kind: 'https', url: selectedUrl }] } : descriptor });
      }));
      const refusal = await observeServerProfileHomeConnection({ profileId: 'selected', serverUrl: selectedUrl,
        token: 'fake-selected-token' }).then(() => null, (error: unknown) => error);
      const owner = await getServerProfile('owner');
      const credential = await readStoredCredentialsForServerId(owner.id);
      await observeServerProfileHomeConnection({ profileId: owner.id,
        serverUrl: owner.localServerUrl ?? owner.serverUrl, token: credential!.token });
      expect(leakedDestinations).toEqual([]);
      expect(refusal).toMatchObject({ code: 'identity_mismatch' });
      expect(await readSettings()).toEqual(before);
      expect(owner.serverUrl).toBe(ownerUrl);
      expect(owner.homeConnectionDescriptor).toEqual(descriptor);
    });
  });

  it.each(['https', 'iroh'] as const)('refuses two-step cross-profile %s endpoint poisoning without disclosing the owner token', async endpointKind => {
    await withTempDir('happier-profile-endpoint-poison-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      const ownerUrl = 'https://owner.example.test';
      const selectedUrl = 'https://different-home.example.test';
      const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_fixture', canonicalServerUrl: ownerUrl,
        revision: 1, endpoints: [{ kind: 'https' as const, url: ownerUrl }] };
      await setServerProfileEndpointsById({ id: 'owner', serverUrl: ownerUrl, webappUrl: ownerUrl });
      await setServerProfileEndpointsById({ id: 'selected', serverUrl: selectedUrl, webappUrl: selectedUrl });
      await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: 'owner', observation: 'exact' });
      await writeCredentialsTokenOnlyForServerId('owner', { token: 'fake-owner-token' });
      await writeCredentialsTokenOnlyForServerId('selected', { token: 'fake-selected-token' });
      const before = await readSettings();
      const leakedDestinations: string[] = [];
      let step = 0;
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
        const url = String(input);
        const isSelected = url.startsWith(`${selectedUrl}/`);
        if (isSelected && new Headers(init?.headers).get('Authorization') === 'Bearer fake-owner-token') {
          leakedDestinations.push(url);
        }
        const poisonedEndpoint = endpointKind === 'https'
          ? { kind: 'https' as const, url: selectedUrl }
          : { kind: 'iroh' as const, endpointId: 'b'.repeat(64), relayUrls: ['https://hostile-relay.example.test/'] };
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_fixture' } },
          homeConnectionDescriptor: isSelected ? { ...descriptor, revision: step + 2,
            canonicalServerUrl: step === 0 ? ownerUrl : selectedUrl,
            endpoints: step === 0 ? [...descriptor.endpoints, poisonedEndpoint] : [poisonedEndpoint] } : descriptor });
      }));
      const firstRefusal = await observeServerProfileHomeConnection({ profileId: 'selected', serverUrl: selectedUrl,
        token: 'fake-selected-token' }).then(() => null, (error: unknown) => error);
      const afterFirst = await readSettings();
      step = 1;
      const secondRefusal = await observeServerProfileHomeConnection({ profileId: 'selected', serverUrl: selectedUrl,
        token: 'fake-selected-token' }).then(() => null, (error: unknown) => error);
      const owner = await getServerProfile('owner');
      const credential = await readStoredCredentialsForServerId(owner.id);
      await observeServerProfileHomeConnection({ profileId: owner.id,
        serverUrl: owner.localServerUrl ?? owner.serverUrl, token: credential!.token });
      expect(firstRefusal).toMatchObject({ code: 'identity_mismatch' });
      expect(secondRefusal).toMatchObject({ code: 'identity_mismatch' });
      expect(afterFirst).toEqual(before);
      expect(await readSettings()).toEqual(before);
      expect(leakedDestinations).toEqual([]);
      expect(owner.homeConnectionDescriptor).toEqual(descriptor);
      expect(owner.serverUrl).toBe(ownerUrl);
    });
  });

  it.each(['omitted', 'known-replacement'] as const)('preserves owner endpoints during %s cross-profile reuse and accepts owner updates', async scenario => {
    await withTempDir('happier-profile-preserve-routes-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      const ownerUrl = 'https://owner.example.test';
      const knownUrl = 'https://known-route.example.test';
      const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_fixture', canonicalServerUrl: ownerUrl,
        revision: 1, endpoints: [{ kind: 'https' as const, url: ownerUrl },
          { kind: 'iroh' as const, endpointId: 'b'.repeat(64), relayUrls: ['https://relay.example.test/'] }] };
      await setServerProfileEndpointsById({ id: 'owner', serverUrl: ownerUrl, localServerUrl: knownUrl, webappUrl: ownerUrl });
      await setServerProfileEndpointsById({ id: 'selected', serverUrl: knownUrl, webappUrl: knownUrl });
      await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: 'owner', observation: 'exact' });
      const incoming = { ...descriptor, revision: 2,
        endpoints: [{ kind: 'https' as const, url: scenario === 'omitted' ? ownerUrl : knownUrl }] };
      const reused = await adoptServerProfileHomeConnectionDescriptor({ descriptor: incoming,
        expectedProfileId: 'selected', observation: 'exact' });
      expect(reused.profile.homeConnectionDescriptor).toEqual({ ...descriptor, revision: 2 });
      const repeated = await adoptServerProfileHomeConnectionDescriptor({ descriptor: incoming,
        expectedProfileId: 'selected', observation: 'exact' });
      expect(repeated.outcome).toBe('unchanged');
      const ownerUpdate = { ...incoming, revision: 3 };
      const updated = await adoptServerProfileHomeConnectionDescriptor({ descriptor: ownerUpdate,
        expectedProfileId: 'owner', observation: 'exact' });
      expect(updated.profile.homeConnectionDescriptor).toEqual(ownerUpdate);
    });
  });

  it('accepts the same Home at a second address after its network addresses moved, and still refuses another endpoint', async () => {
    await withTempDir('happier-profile-moved-addresses-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      const ownerUrl = 'https://owner.example.test';
      const selectedUrl = 'http://127.0.0.1:3012';
      const iroh = { kind: 'iroh' as const, endpointId: 'b'.repeat(64),
        relayUrls: ['https://relay.example.test/'], directAddresses: ['192.0.2.10:4000'] };
      const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_fixture', canonicalServerUrl: ownerUrl,
        revision: 1, endpoints: [{ kind: 'https' as const, url: ownerUrl }, iroh] };
      await setServerProfileEndpointsById({ id: 'owner', serverUrl: ownerUrl, webappUrl: ownerUrl });
      await setServerProfileEndpointsById({ id: 'selected', serverUrl: selectedUrl, webappUrl: ownerUrl });
      await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: 'owner', observation: 'exact' });
      const before = await readSettings();
      const observedAtSelected = async (endpoint: typeof iroh) => {
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
          capabilities: { serverIdentity: { serverIdentityId: 'srv_fixture' } },
          homeConnectionDescriptor: { ...descriptor, revision: 2, endpoints: [descriptor.endpoints[0], endpoint] } })));
        return await observeServerProfileHomeConnection({ profileId: 'selected', serverUrl: selectedUrl, token: 'fake-selected-token' });
      };
      for (const other of [{ ...iroh, endpointId: 'c'.repeat(64) }, { ...iroh, relayUrls: ['https://other-relay.example.test/'] }]) {
        await expect(observedAtSelected(other)).rejects.toMatchObject({ code: 'identity_mismatch' });
      }

      const moved = { ...iroh, directAddresses: ['198.51.100.20:4000'] };
      expect((await observedAtSelected(moved)).profile.id).toBe('owner');
      expect(await readSettings()).toEqual(before);

      // The owner's own observation still learns the addresses published at that same revision.
      const ownerUpdate = { ...descriptor, revision: 2, endpoints: [descriptor.endpoints[0]!, moved] };
      const refreshed = await adoptServerProfileHomeConnectionDescriptor({ descriptor: ownerUpdate,
        expectedProfileId: 'owner', observation: 'exact' });
      expect(refreshed.profile.homeConnectionDescriptor).toEqual(ownerUpdate);
    });
  });

  it.each(['localServerUrl', 'descriptor'] as const)('allows reuse at a known %s URL', async knownRoute => {
    await withTempDir('happier-profile-known-route-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      const ownerUrl = 'https://owner.example.test';
      const knownUrl = 'https://known-route.example.test';
      const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_fixture', canonicalServerUrl: ownerUrl,
        revision: 1, endpoints: [{ kind: 'https' as const, url: knownRoute === 'descriptor' ? knownUrl : ownerUrl }] };
      await setServerProfileEndpointsById({ id: 'owner', serverUrl: ownerUrl, webappUrl: ownerUrl,
        ...(knownRoute === 'localServerUrl' ? { localServerUrl: knownUrl } : {}) });
      await setServerProfileEndpointsById({ id: 'selected', serverUrl: knownUrl, webappUrl: knownUrl });
      await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: 'owner', observation: 'exact' });
      const advanced = { ...descriptor, revision: 2, canonicalServerUrl: `${knownUrl}/` };
      const adopted = await adoptServerProfileHomeConnectionDescriptor({ descriptor: advanced,
        expectedProfileId: 'selected', observation: 'exact' });
      expect(adopted.profile.id).toBe('owner');
      expect(adopted.profile.homeConnectionDescriptor).toEqual(advanced);
    });
  });

  it.each(['advisory', 'different-home'] as const)('refuses profile reuse for %s observations', async scenario => {
    await withTempDir('happier-profile-identity-refusal-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      const serverUrl = 'http://fixture.localhost:3012';
      const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_fixture', canonicalServerUrl: serverUrl,
        revision: 1, endpoints: [{ kind: 'https' as const, url: serverUrl }] };
      await setServerProfileEndpointsById({ id: 'owner', serverUrl, webappUrl: serverUrl });
      await setServerProfileEndpointsById({ id: 'selected', serverUrl, webappUrl: serverUrl });
      await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: 'owner', observation: 'exact' });
      if (scenario === 'different-home') await adoptServerProfileHomeConnectionDescriptor({
        descriptor: { ...descriptor, homeServerIdentityId: 'srv_other' }, expectedProfileId: 'selected', observation: 'exact',
      });
      const before = await readSettings();
      await expect(adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: 'selected',
        observation: scenario === 'advisory' ? 'advisory' : 'exact' })).rejects.toMatchObject({ code: 'identity_mismatch' });
      expect(await readSettings()).toEqual(before);
    });
  });

  it.each([
    { refusal: 'a Home saved under another entry', entry: 'selected', claims: 'srv_owner', help: ['--server owner'], not: ['server remove'] },
    { refusal: 'a replaced Home', entry: 'selected', saved: 'srv_before', claims: 'srv_after', help: ['server remove selected'], not: [] },
    { refusal: 'a replaced Happier Cloud', entry: 'cloud', saved: 'srv_before', claims: 'srv_after', help: ['server remove cloud'], not: [] },
    { refusal: 'a Stack identity owned by another entry', entry: 'selected', saved: 'srv_before', claims: 'srv_owner', replaces: 'srv_before',
      help: [], not: ['--server', 'server remove'] },
  ])('gives the help that fits $refusal', async ({ entry, saved, claims, replaces, help, not }) => {
    await withTempDir('happier-profile-refusal-help-', async homeDir => {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
      reloadConfiguration();
      const publishedAt = (serverUrl: string, homeServerIdentityId: string) => ({ v: 1 as const, homeServerIdentityId,
        canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https' as const, url: serverUrl }] });
      const ownerUrl = 'https://owner.example.test';
      await setServerProfileEndpointsById({ id: 'owner', serverUrl: ownerUrl, webappUrl: ownerUrl });
      await adoptServerProfileHomeConnectionDescriptor({ descriptor: publishedAt(ownerUrl, 'srv_owner'),
        expectedProfileId: 'owner', observation: 'exact' });
      if (entry !== 'cloud') {
        await setServerProfileEndpointsById({ id: entry, serverUrl: 'https://selected.example.test', webappUrl: 'https://selected.example.test' });
      }
      const serverUrl = entry === 'cloud' ? 'https://cloud.example.test' : (await getServerProfile(entry)).serverUrl;
      if (saved) await adoptServerProfileHomeConnectionDescriptor({ descriptor: publishedAt(serverUrl, saved),
        expectedProfileId: entry, createIfMissing: true, observation: 'exact' });

      const refusal = await adoptServerProfileHomeConnectionDescriptor({ descriptor: publishedAt(serverUrl, claims), expectedProfileId: entry,
        observation: 'exact', ...(replaces ? { replacesHomeServerIdentityId: replaces } : {}) }).then(() => null, (error: unknown) => error);

      expect(refusal).toMatchObject({ code: 'identity_mismatch' });
      for (const advice of help) expect((refusal as Error).message).toContain(advice);
      for (const advice of not) expect((refusal as Error).message).not.toContain(advice);
    });
  });

  it.each(['env', 'stack'] as const)('starts a seeded daemon when the %s profile already owns its Home', async ownerKind => {
    await withTempDir('happier-profile-identity-reuse-', async homeDir => {
      const serverUrl = 'http://fixture.localhost:3012';
      const envId = deriveServerIdFromUrl(serverUrl);
      const stackId = 'stack_fixture__id_account';
      const ownerId = ownerKind === 'env' ? envId : stackId;
      const selectedId = ownerKind === 'env' ? stackId : envId;
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: serverUrl,
        HAPPIER_WEBAPP_URL: serverUrl, HAPPIER_ACTIVE_SERVER_ID: selectedId });
      reloadConfiguration();
      await setServerProfileEndpointsById({ id: ownerId, serverUrl, webappUrl: serverUrl });
      const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_fixture', canonicalServerUrl: serverUrl,
        revision: 1, endpoints: [{ kind: 'https' as const, url: serverUrl }] };
      await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: ownerId, observation: 'exact' });
      const bearer = randomUUID();
      const ownerBearer = randomUUID();
      await writeCredentialsTokenOnlyForServerId(ownerId, { token: ownerBearer });
      await writeCredentialsTokenOnlyForServerId(selectedId, { token: bearer });
      await updateMachineRegistration(() => ({ machineId: 'selected-machine' }), selectedId);
      await updateMachineRegistration(() => ({ machineId: 'owner-machine' }), ownerId);
      const before = await readSettings();
      const profile = await resolveCurrentDaemonHomeProfile();
      expect(profile.id).toBe(selectedId);
      expect(profile.homeConnectionDescriptor).toBeUndefined();
      const advanced = { ...descriptor, revision: 2 };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
        homeConnectionDescriptor: advanced })));
      const transport = await prepareDaemonHomeIrohTransport({ runtime: null, profile, token: bearer });
      try {
        expect(await transport.verifyAuthenticated(bearer)).toEqual({ status: 'ready' });
      } finally { await transport.release(); }
      const observation = await observeServerProfileHomeConnection({ profileId: selectedId, serverUrl, token: bearer });
      expect(observation.profile.id).toBe(ownerId);
      expect((await getServerProfile(ownerId)).homeConnectionDescriptor).toEqual(advanced);
      expect((await listServerProfiles()).filter(saved => saved.homeConnectionDescriptor?.homeServerIdentityId === descriptor.homeServerIdentityId)
        .map(saved => saved.id)).toEqual([ownerId]);
      expect((await getServerProfile(selectedId)).homeConnectionDescriptor).toBeUndefined();
      const after = await readSettings();
      expect(after.activeServerId).toBe(before.activeServerId);
      await expect(readMachineRegistration(selectedId)).resolves.toEqual({ machineId: 'selected-machine' });
      await expect(readMachineRegistration(ownerId)).resolves.toEqual({ machineId: 'owner-machine' });
      expect((await readStoredCredentialsForServerId(selectedId))?.token === bearer).toBe(true);
      expect((await readStoredCredentialsForServerId(ownerId))?.token === ownerBearer).toBe(true);
    });
  });
});
