import { readMachineRegistration, updateMachineRegistration, type MachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { configuration, reloadConfiguration } from '@/configuration';
import { clearDeliberateHomeSignOut, hasDeliberateHomeSignOut, readAccountChangesCursors, writeAccountChangesCursor, readCredentials, readSettings, readStoredCredentialsForServerId, updateSettings, writeCredentialsDataKey, writeCredentialsTokenOnlyForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { deriveServerIdFromName, deriveServerIdFromUrl } from '@/server/serverId';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

describe('server profiles', () => {
  const envKeys = ['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL',
    'HAPPIER_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE'] as const;
  let envScope = createEnvKeyScope(envKeys);

  it('retains a deliberate sign-out only for that profile until sign-in or removal', async () => {
    await withTempDir('happier-cli-home-sign-out-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
        HAPPIER_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined });
      reloadConfiguration();
      const profiles = await import('./serverProfiles');
      const { signOutActiveHome } = await import('@/cli/commands/auth/retireActiveHomeSignIn');
      const { authAndPrepareDaemonMachineIfNeeded } = await import('@/ui/auth');
      const firstUrl = 'https://first.example.test';
      const secondUrl = 'https://second.example.test';
      const first = await profiles.addServerProfile({ name: 'first', serverUrl: firstUrl, webappUrl: firstUrl });
      const second = await profiles.addServerProfile({ name: 'second', serverUrl: secondUrl, webappUrl: secondUrl });
      await profiles.useServerProfile(first.id);
      reloadConfiguration();
      await writeStoredCredentialsForServerId(first.id, { token: 'local-sign-in', encryption: null });
      await writeStoredCredentialsForServerId(second.id, { token: 'other-sign-in', encryption: null });
      const settingsBeforeSignOut = await readFile(configuration.settingsFile, 'utf8');
      await signOutActiveHome(null);
      expect(await readFile(configuration.settingsFile, 'utf8')).toBe(settingsBeforeSignOut);
      await expect(readStoredCredentialsForServerId(first.id)).resolves.toBeNull();

      // Selecting the Home again must not adopt a credential under its old URL key.
      await writeStoredCredentialsForServerId(deriveServerIdFromUrl(firstUrl), { token: 'old-sign-in', encryption: null });
      await profiles.useServerProfile(first.id);
      reloadConfiguration();
      await expect(authAndPrepareDaemonMachineIfNeeded()).rejects.toThrow('You are signed out of this Home.');
      await profiles.useServerProfile(second.id);
      reloadConfiguration();
      expect(await hasDeliberateHomeSignOut(first.id)).toBe(true);
      expect(await hasDeliberateHomeSignOut(second.id)).toBe(false);
      await expect(readStoredCredentialsForServerId(second.id)).resolves.toMatchObject({ token: 'other-sign-in' });
      const settingsBeforeSignIn = await readFile(configuration.settingsFile, 'utf8');
      await clearDeliberateHomeSignOut(first.id);
      expect(await readFile(configuration.settingsFile, 'utf8')).toBe(settingsBeforeSignIn);
      expect(await hasDeliberateHomeSignOut(first.id)).toBe(false);
      await profiles.useServerProfile(first.id);
      reloadConfiguration();
      await signOutActiveHome(null);
      await profiles.useServerProfile(second.id);
      reloadConfiguration();
      await profiles.removeServerProfile(first.id);
      await profiles.addServerProfile({ name: 'first', serverUrl: firstUrl, webappUrl: firstUrl });
      expect(await hasDeliberateHomeSignOut(first.id)).toBe(false);
    });
  });

  it.each([false, true])('saves sibling Home paths without overwriting the first profile (local routes: %s)', async (localRoutes) => {
    await withTempDir('happier-cli-gateway-homes-', async homeDir => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      const { getServerProfile, upsertServerProfileByUrl } = await import('./serverProfiles');
      const firstUrl = 'https://gw.example.test/a';
      const secondUrl = localRoutes ? 'https://other.example.test/b' : 'https://gw.example.test/b';
      const first = await upsertServerProfileByUrl({ name: 'first', serverUrl: firstUrl,
        webappUrl: firstUrl, ...(localRoutes ? { localServerUrl: 'http://localhost:3005/a' } : {}) });
      await writeStoredCredentialsForServerId(first.id, { token: 'home-a-token', encryption: null });
      const second = await upsertServerProfileByUrl({ name: 'second', serverUrl: secondUrl,
        webappUrl: secondUrl, ...(localRoutes ? { localServerUrl: 'http://localhost:3005/b' } : {}), use: true });
      expect(second.id).not.toBe(first.id);
      expect((await getServerProfile(first.id)).serverUrl).toBe(firstUrl);
      await expect(readStoredCredentialsForServerId(first.id)).resolves.toMatchObject({ token: 'home-a-token' });
      await expect(readStoredCredentialsForServerId(second.id)).resolves.toBeNull();
    });
  });

  it('adopts an address-specific preview sign-in and leaves an ambiguous origin-only sign-in out', async () => {
    await withTempDir('happier-cli-gateway-legacy-', async homeDir => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      const { upsertServerProfileByUrl } = await import('./serverProfiles');
      await writeStoredCredentialsForServerId('env_38d98eea', { token: 'unbound-origin-token', encryption: null });
      await writeStoredCredentialsForServerId('env_e6f02791', { token: 'preview-home-a-token', encryption: null });
      const firstUrl = 'https://GW.example.test:443/a';
      const first = await upsertServerProfileByUrl({ name: 'first', serverUrl: firstUrl, webappUrl: firstUrl, use: true });
      await expect(readStoredCredentialsForServerId(first.id)).resolves.toMatchObject({ token: 'preview-home-a-token' });
      const secondUrl = 'https://gw.example.test/b';
      const second = await upsertServerProfileByUrl({ name: 'second', serverUrl: secondUrl, webappUrl: secondUrl, use: true });
      await expect(readStoredCredentialsForServerId(second.id)).resolves.toBeNull();
    });
  });

  it('does not retain deliberate sign-out when the credential cannot be removed', async () => {
    await withTempDir('happier-cli-failed-sign-out-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      const current = await import('@/configuration');
      current.reloadConfiguration();
      const { addServerProfile } = await import('./serverProfiles');
      const { signOutActiveHome } = await import('@/cli/commands/auth/retireActiveHomeSignIn');
      const { hasDeliberateHomeSignOut } = await import('@/persistence');
      const serverUrl = 'https://sign-out.example.test';
      const profile = await addServerProfile({ name: 'sign-out', serverUrl, webappUrl: serverUrl, use: true });
      current.reloadConfiguration();
      expect(current.configuration.activeServerId).toBe(profile.id);
      mkdirSync(current.configuration.privateKeyFile);

      await expect(signOutActiveHome(null)).rejects.toMatchObject({ code: expect.any(String) });
      await expect(hasDeliberateHomeSignOut(profile.id)).resolves.toBe(false);
    });
  });

  it('binds portable visual acknowledgements through an established Home and publishes portable transcript correspondence', async () => {
    await withTempDir('happier-cli-visual-home-', async homeDir => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      const { addServerProfile, adoptServerProfileHomeConnectionDescriptor } = await import('./serverProfiles');
      const { prepareCommittedAgentMessageViaPort } = await import('@/api/session/client/transcript/commitMessages');
      const profile = await addServerProfile({ name: 'visual-daemon', serverUrl: 'https://visual.example.test', webappUrl: 'https://visual.example.test' });
      const port: import('@/api/session/client/transcript/sendMessages').SessionClientTranscriptSendPort = {
        sessionId: 'session', serverId: profile.id, socket: { connected: true, emit: () => {} },
        outboundShapeLogger: { log: () => {} }, debug: () => {}, debugLargeJson: () => {}, getMetadataSnapshot: () => null,
        buildOutboundSessionMessagePayload: content => ({ t: 'plain', v: content }),
        toolCallCanonicalNameByProviderAndId: new Map(), permissionToolCallRawInputByProviderAndId: new Map(), toolCallInputByProviderAndId: new Map(),
      };
      const input = { itemId: 'visual', expectedItemRevision: null, destination: 'transcript',
        item: { v: 1, title: 'Visual', frame: 'frameless', height: { mode: 'auto', fallback: 'regular' },
          source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'Visual' } } } } };
      const output = { v: 1, serverId: 'srv_visual_home', sessionId: 'session', destination: null, itemDestination: 'transcript',
        result: { operation: 'upsert_item', itemId: 'visual', outcome: 'created', itemRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' } };
      const toolNormalizationSource = { protocol: 'acp', agent: { pluginId: 'example.agent', localId: 'fixture' } } as const;
      const commit = async (serverId = output.serverId) => {
        await prepareCommittedAgentMessageViaPort(port, 'codex', { type: 'tool-call', callId: 'visual-call', id: 'call',
          name: 'session_board_item_upsert', input }, { localId: 'call', toolNormalizationSource });
        return prepareCommittedAgentMessageViaPort(port, 'codex', { type: 'tool-result', callId: 'visual-call', id: 'result',
          output: { ...output, serverId } }, { localId: 'result', toolNormalizationSource });
      };
      expect(await commit()).not.toHaveProperty('surfaceItemReference');
      await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact',
        descriptor: { v: 1, homeServerIdentityId: 'srv_visual_home', canonicalServerUrl: profile.serverUrl,
          revision: 1, endpoints: [{ kind: 'https', url: profile.serverUrl }] } });
      expect(await commit()).toHaveProperty('surfaceItemReference.references.0.sourceAddress', { serverId: 'srv_visual_home', sessionId: 'session' });
      expect(await commit('srv_another_home')).not.toHaveProperty('surfaceItemReference');
    });
  });

  function deriveLegacyEnvServerIdFromUrl(url: string): string {
    const raw = String(url ?? '').trim().replace(/\/+$/, '');
    if (!raw) return 'env_0';
    let h = 2166136261;
    for (let i = 0; i < raw.length; i += 1) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `env_${(h >>> 0).toString(16)}`;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    envScope.restore();
    envScope = createEnvKeyScope(envKeys);
    vi.resetModules();
  });

  it.each(['tokenOnly', 'dataKey', 'legacy'] as const)('establishes the same exact Home binding for a seeded %s credential', async material => {
    await withTempDir('happier-cli-seeded-home-', async homeDir => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      const { addServerProfile, getServerProfile, isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId,
        refreshServerProfileHomeConnectionDescriptor } = await import('./serverProfiles');
      const serverUrl = 'https://seeded.example.test';
      const profile = await addServerProfile({ name: 'seeded', serverUrl, webappUrl: serverUrl });
      const focused = await addServerProfile({ name: 'other', serverUrl: 'https://other.example.test',
        webappUrl: 'https://other.example.test', use: true });
      const token = 'fixture-home-token';
      const machineKey = new Uint8Array(32).fill(7);
      await writeStoredCredentialsForServerId(profile.id, { token, encryption: material === 'tokenOnly' ? null
        : material === 'legacy' ? { type: 'legacy', secret: machineKey }
        : { type: 'dataKey', machineKey, publicKey: deriveBoxPublicKeyFromSeed(machineKey) } });
      const credentials = await readStoredCredentialsForServerId(profile.id);
      expect(credentials).not.toBeNull();
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe(`${serverUrl}/v1/features/authenticated`);
        expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_seeded' } },
          homeConnectionDescriptor: { v: 1, homeServerIdentityId: 'srv_seeded', canonicalServerUrl: serverUrl,
            revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
      }));
      expect(await isServerProfileHomeIdentity(profile.id, 'srv_seeded')).toBe(false);
      expect(await refreshServerProfileHomeConnectionDescriptor({ profileId: profile.id, serverUrl, token: credentials!.token })).toBe('updated');
      expect(await isServerProfileHomeIdentity(profile.id, 'srv_seeded')).toBe(true);
      expect(await isServerProfileHomeIdentity('srv_seeded', profile.id)).toBe(true);
      expect(await isServerProfileHomeIdentity('srv_seeded', focused.id)).toBe(false);
      expect(await resolveServerProfileHomeIdentityId(profile.id)).toBe('srv_seeded');
      expect(await resolveServerProfileHomeIdentityId('srv_seeded')).toBe('srv_seeded');
      expect(await isServerProfileHomeIdentity(profile.id, 'srv_other')).toBe(false);
      expect((await getServerProfile(focused.id)).homeConnectionDescriptor).toBeUndefined();
      expect((await readSettings()).activeServerId).toBe(focused.id);
      expect(await readStoredCredentialsForServerId(profile.id)).toEqual(credentials);
    });
  });

  it('binds an authenticated env-only credential without changing its scope or the focused Home', async () => {
    await withTempDir('happier-cli-env-home-', async homeDir => {
      const serverUrl = 'https://env.example.test';
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: serverUrl });
      reloadConfiguration();
      const id = configuration.activeServerId;
      await writeCredentialsTokenOnlyForServerId(id, { token: 'env-home-token' });
      const before = await readSettings();
      const { resolveCurrentDaemonHomeProfile } = await import('@/daemon/peer/iroh/daemonHomeIrohTransport');
      const profile = await resolveCurrentDaemonHomeProfile();
      expect(profile.id).toBe(id);
      expect(profile.homeConnectionDescriptor).toBeUndefined();
      const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_env_home', canonicalServerUrl: serverUrl,
        revision: 1, endpoints: [{ kind: 'https' as const, url: serverUrl }] };
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
        homeConnectionDescriptor: descriptor })));
      const { refreshServerProfileHomeConnectionDescriptor, getServerProfile } = await import('./serverProfiles');
      expect(await refreshServerProfileHomeConnectionDescriptor({ profileId: id, serverUrl, token: 'env-home-token' }))
        .toBe('updated');
      expect((await getServerProfile(id)).homeConnectionDescriptor).toEqual(descriptor);
      expect((await readSettings()).activeServerId).toBe(before.activeServerId);
      expect((await readStoredCredentialsForServerId(id))?.token).toBe('env-home-token');
    });
  });

  it.each(['public', 'unsupported', 'identity-mismatch', 'profile-mismatch'] as const)(
    'does not assign exact authority from a %s observation', async scenario => {
      await withTempDir('happier-cli-home-refusal-', async homeDir => {
        envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
          HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
        reloadConfiguration();
        const { addServerProfile, adoptServerProfileHomeConnectionDescriptor, getServerProfile,
          isServerProfileHomeIdentity, refreshServerProfileHomeConnectionDescriptor } = await import('./serverProfiles');
        const serverUrl = 'https://observed.example.test';
        const profile = await addServerProfile({ name: 'observed', serverUrl, webappUrl: serverUrl });
        const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_observed', canonicalServerUrl: serverUrl,
          revision: 1, endpoints: [{ kind: 'https' as const, url: serverUrl }] };
        if (scenario === 'profile-mismatch') await adoptServerProfileHomeConnectionDescriptor({
          expectedProfileId: profile.id, descriptor: { ...descriptor, homeServerIdentityId: 'srv_original' }, observation: 'exact' });
        const before = await getServerProfile(profile.id);
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
          if (scenario === 'unsupported' || scenario === 'public' && String(url).endsWith('/authenticated')) return new Response(null, { status: 404 });
          return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId:
            scenario === 'identity-mismatch' ? 'srv_wrong' : descriptor.homeServerIdentityId } }, homeConnectionDescriptor: descriptor });
        }));
        const observation = refreshServerProfileHomeConnectionDescriptor({ profileId: profile.id, serverUrl, token: 'fixture-token' });
        if (scenario === 'public' || scenario === 'unsupported') await expect(observation).resolves.toBe('unavailable');
        else await expect(observation).rejects.toThrow();
        expect(await getServerProfile(profile.id)).toEqual(before);
        expect(await isServerProfileHomeIdentity(profile.id, 'srv_observed')).toBe(false);
      });
    });

  it.each(['refresh', 'alias', 'other-home', 'stale', 'conflict', 'public', 'signed-out', 'unsafe-http'] as const)('reconciles a changed descriptor endpoint through authenticated Home publication: %s', async (scenario) => {
    await withTempDir('happier-cli-profile-port-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      const { setServerProfileEndpointsById, adoptServerProfileHomeConnectionDescriptor, getServerProfile } = await import('./serverProfiles');
      const id = 'stack_qa__id_default';
      const oldOrigin = 'http://qa.localhost:3014';
      const newOrigin = 'http://qa.localhost:3012';
      const requestedOrigin = scenario === 'alias' ? 'http://localhost:3012' : newOrigin;
      await setServerProfileEndpointsById({ id, serverUrl: oldOrigin, webappUrl: oldOrigin, use: true });
      const oldDescriptor = { v: 1 as const, homeServerIdentityId: 'srv_port_home', canonicalServerUrl: oldOrigin,
        revision: 32, endpoints: [{ kind: 'https' as const, url: oldOrigin }] };
      await adoptServerProfileHomeConnectionDescriptor({ descriptor: oldDescriptor, expectedProfileId: id, observation: 'exact' });
      await writeCredentialsTokenOnlyForServerId(id, { token: 'fixture-port-token' });
      if (scenario === 'refresh') {
        // Reproduce the live Stack state: its ordinary URLs were already
        // rewritten, but the saved authoritative descriptor still has 3014.
        await updateSettings(settings => ({ ...settings, servers: { ...settings.servers,
          [id]: { ...settings.servers![id], serverUrl: newOrigin,
            localServerUrl: 'http://127.0.0.1:3012', webappUrl: newOrigin },
        } }));
      }
      const published = { ...oldDescriptor, canonicalServerUrl: newOrigin,
        homeServerIdentityId: scenario === 'other-home' ? 'srv_other_home' : oldDescriptor.homeServerIdentityId,
        revision: scenario === 'stale' ? 31 : scenario === 'conflict' ? 32 : 33,
        endpoints: [{ kind: 'https' as const, url: newOrigin }] };
      // Only the network boundary is mocked; schema parsing, credential lookup,
      // identity verification, revision admission and profile persistence are real.
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        if (scenario === 'signed-out') return new Response(null, { status: 401 });
        if (scenario === 'unsafe-http') throw new Error('Unsafe carrier must not receive a credential');
        if (scenario === 'public' && String(url).endsWith('/authenticated')) return new Response(null, { status: 404 });
        if (scenario === 'public') return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: published.homeServerIdentityId } }, homeConnectionDescriptor: published });
        if (String(url) === 'http://127.0.0.1:3012/v1/features') {
          return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: published.homeServerIdentityId } } });
        }
        expect(String(url)).toBe('http://127.0.0.1:3012/v1/features/authenticated');
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-port-token');
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: published.homeServerIdentityId } },
          homeConnectionDescriptor: published });
      }));
      const update = setServerProfileEndpointsById({ id, serverUrl: requestedOrigin,
        localServerUrl: scenario === 'unsafe-http' ? 'http://unsafe.example.test:3012' : 'http://127.0.0.1:3012', webappUrl: requestedOrigin, use: true });
      if (scenario === 'refresh' || scenario === 'alias') {
        await expect(update).resolves.toMatchObject({ id, serverUrl: requestedOrigin, localServerUrl: 'http://127.0.0.1:3012',
          homeConnectionDescriptor: published, homeConnectionDescriptorAuthority: 'exact' });
        expect((await getServerProfile(id)).homeConnectionDescriptor).toEqual(published);
      } else {
        if (scenario === 'stale') await expect(update).rejects.toMatchObject({ code: 'stale_home_descriptor' });
        else if (scenario === 'conflict') await expect(update).rejects.toMatchObject({ code: 'home_descriptor_conflict' });
        else if (scenario === 'signed-out') await expect(update).rejects.toMatchObject({ code: 'not_authenticated' });
        else if (scenario === 'public') await expect(update).rejects.toMatchObject({ code: 'server_identity_unavailable' });
        else if (scenario === 'other-home') await expect(update).rejects.toMatchObject({ code: 'HOME_AUTHORITY_MISMATCH' });
        else await expect(update).rejects.toThrow();
        expect(await getServerProfile(id)).toMatchObject({ serverUrl: oldOrigin, homeConnectionDescriptor: oldDescriptor });
        if (scenario === 'unsafe-http') expect(fetch).not.toHaveBeenCalled();
      }
    });
  });

  it.each(['valid', 'revoked'] as const)('renews the retained sign-in before reconciling its moved public endpoint (%s)', async (refresh) => {
    await withTempDir('happier-cli-retained-home-', async homeDir => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      reloadConfiguration();
      const { setServerProfileEndpointsById, adoptServerProfileHomeConnectionDescriptor, getServerProfile } = await import('./serverProfiles');
      const id = 'stack_retained__id_default';
      const oldOrigin = 'https://old-stack.example.test';
      const newOrigin = 'https://moved-stack.example.test';
      const localOrigin = 'http://127.0.0.1:3012';
      await setServerProfileEndpointsById({ id, serverUrl: oldOrigin, localServerUrl: localOrigin, webappUrl: oldOrigin, use: true });
      const saved = { v: 1 as const, homeServerIdentityId: 'srv_retained', canonicalServerUrl: oldOrigin,
        revision: 1, endpoints: [{ kind: 'https' as const, url: oldOrigin }] };
      await adoptServerProfileHomeConnectionDescriptor({ descriptor: saved, expectedProfileId: id, observation: 'exact' });
      const tokenAt = (offset: number) => `e30.${Buffer.from(JSON.stringify({
        sub: 'account', sid: 'sign-in', exp: Math.floor(Date.now() / 1000) + offset,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
      })).toString('base64url')}.fixture`;
      const expired = tokenAt(-300);
      const current = tokenAt(3600);
      await writeCredentialsTokenOnlyForServerId(id, { token: expired, refreshCredential: 'hpr1.signin.fixture' });
      const published = { ...saved, revision: 2, canonicalServerUrl: newOrigin,
        endpoints: [{ kind: 'https' as const, url: newOrigin }] };
      let refreshRequests = 0;
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        if (String(url) === `${localOrigin}/v1/features`) {
          return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: saved.homeServerIdentityId } } });
        }
        if (String(url) === `${localOrigin}/v1/auth/refresh-credential`) {
          refreshRequests += 1;
          return refresh === 'valid'
            ? Response.json({ token: current, refreshCredential: 'hpr1.signin.rotated' })
            : Response.json({ error: 'invalid_refresh_credential' }, { status: 401 });
        }
        if (String(url) === `${localOrigin}/v1/features/authenticated`) {
          if (new Headers(init?.headers).get('Authorization') !== `Bearer ${current}`) {
            return new Response(null, { status: 401 });
          }
          return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: saved.homeServerIdentityId } },
            homeConnectionDescriptor: published });
        }
        return new Response(null, { status: 404 });
      }));
      const reconcile = setServerProfileEndpointsById({ id, serverUrl: newOrigin, localServerUrl: localOrigin, webappUrl: newOrigin });
      if (refresh === 'valid') {
        await expect(reconcile).resolves.toMatchObject({ id, homeConnectionDescriptor: published });
        expect((await readStoredCredentialsForServerId(id))?.token === current).toBe(true);
      } else {
        await expect(reconcile).rejects.toMatchObject({ code: 'not_authenticated' });
        expect(await getServerProfile(id)).toMatchObject({ homeConnectionDescriptor: saved });
      }
      expect(refreshRequests).toBe(1);
    });
  });

  it('adds a server profile and can switch active server', async () => {
    await withTempDir('happier-cli-servers-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const {
        addServerProfile,
        getActiveServerProfile,
        useServerProfile,
        listServerProfiles,
      } = await import('./serverProfiles');

      const initialIds = (await listServerProfiles()).map(profile => profile.id);
      const before = await addServerProfile({ name: 'first', serverUrl: 'https://first.example.test',
        webappUrl: 'https://first.example.test', use: true });
      expect((await getActiveServerProfile()).id).toBe(before.id);

      const created = await addServerProfile({
        name: 'selfhost',
        serverUrl: 'https://stack.example.test',
        webappUrl: 'https://app.example.test',
        use: true,
      });
      expect(created.id).toBe('selfhost');

      const active = await getActiveServerProfile();
      expect(active.id).toBe('selfhost');

      await useServerProfile(before.id);
      expect((await getActiveServerProfile()).id).toBe(before.id);

      await useServerProfile('SelfHost');
      expect((await getActiveServerProfile()).id).toBe('selfhost');

      const list = await listServerProfiles();
      expect(list.map((s: { id: string }) => s.id).sort()).toEqual([...initialIds, before.id, created.id].sort());
    });
  });

  it('persists the protocol-owned Home descriptor on the active profile without recomposing it', async () => {
    await withTempDir('happier-cli-home-descriptor-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const {
        addServerProfile,
        getActiveServerProfile,
        reconcileActiveServerProfileHomeConnectionDescriptor,
        setActiveServerProfileHomeConnectionDescriptor,
        setServerProfileEndpointsById,
      } = await import('./serverProfiles');
      const profile = await addServerProfile({
        name: 'personal-home',
        serverUrl: 'http://127.0.0.1:43123',
        webappUrl: 'https://app.example.test',
        use: true,
      });
      const descriptor = {
        v: 1 as const,
        homeServerIdentityId: 'srv_home_cli',
        canonicalServerUrl: 'http://127.0.0.1:43123',
        revision: 7,
        endpoints: [{
          kind: 'iroh' as const,
          endpointId: 'c'.repeat(64),
          relayUrls: ['https://relay.example.test/'],
          directAddresses: ['127.0.0.1:7777'],
        }],
      };

      await setActiveServerProfileHomeConnectionDescriptor(descriptor);
      const firstPersisted = await getActiveServerProfile();
      expect(firstPersisted.homeConnectionDescriptor).toEqual(descriptor);

      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(firstPersisted.updatedAt + 1_000);
      await setActiveServerProfileHomeConnectionDescriptor(descriptor);
      nowSpy.mockRestore();
      expect((await getActiveServerProfile()).updatedAt).toBe(firstPersisted.updatedAt);

      await expect(reconcileActiveServerProfileHomeConnectionDescriptor({
        ...descriptor,
        revision: 8,
        endpoints: [{
          kind: 'iroh',
          endpointId: 'c'.repeat(64),
          relayUrls: ['https://relay-new.example.test/'],
        }],
      })).resolves.toMatchObject({ outcome: 'updated' });
      expect((await getActiveServerProfile()).homeConnectionDescriptor).toEqual({
        ...descriptor,
        revision: 8,
        endpoints: [{
          kind: 'iroh',
          endpointId: 'c'.repeat(64),
          relayUrls: ['https://relay-new.example.test/'],
        }],
      });

      const currentDescriptor = (await getActiveServerProfile()).homeConnectionDescriptor;
      expect(currentDescriptor).toBeDefined();
      await expect(reconcileActiveServerProfileHomeConnectionDescriptor(
        currentDescriptor!,
      )).resolves.toMatchObject({ outcome: 'unchanged' });
      await expect(reconcileActiveServerProfileHomeConnectionDescriptor({
        ...descriptor,
        revision: 7,
      })).resolves.toMatchObject({ outcome: 'stale' });

      await setServerProfileEndpointsById({
        id: profile.id,
        serverUrl: descriptor.canonicalServerUrl,
        webappUrl: 'https://app.example.test',
      });
      expect((await getActiveServerProfile()).homeConnectionDescriptor).toEqual({
        ...descriptor,
        revision: 8,
        endpoints: [{
          kind: 'iroh',
          endpointId: 'c'.repeat(64),
          relayUrls: ['https://relay-new.example.test/'],
        }],
      });
    });
  });

  it('enriches same-revision exact public Home routes and preserves private addresses without accepting conflicts', async () => {
    await withTempDir('happier-cli-home-direct-addresses-', async homeDir => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      vi.resetModules();
      const { adoptServerProfileHomeConnectionDescriptor, getServerProfile } = await import('./serverProfiles');
      const endpoint = { kind: 'iroh' as const, endpointId: 'b'.repeat(64), relayUrls: ['https://relay.example.test/'] };
      const publicDescriptor = { v: 1 as const, homeServerIdentityId: 'srv_direct_addresses',
        canonicalServerUrl: 'https://home.example.test', revision: 7, endpoints: [endpoint] };
      const authenticated = { ...publicDescriptor,
        endpoints: [{ ...endpoint, directAddresses: ['192.0.2.1:42000'] }] };
      const initial = await adoptServerProfileHomeConnectionDescriptor({ descriptor: publicDescriptor, observation: 'exact' });
      const adopt = (descriptor: typeof publicDescriptor) => adoptServerProfileHomeConnectionDescriptor({
        descriptor, expectedProfileId: initial.profile.id, observation: 'exact',
      });

      expect(await adopt(authenticated)).toMatchObject({ outcome: 'updated',
        profile: { homeConnectionDescriptor: authenticated } });
      expect((await getServerProfile(initial.profile.id)).homeConnectionDescriptor).toEqual(authenticated);
      expect(await adopt(publicDescriptor)).toMatchObject({ outcome: 'unchanged',
        profile: { homeConnectionDescriptor: authenticated } });
      expect((await getServerProfile(initial.profile.id)).homeConnectionDescriptor).toEqual(authenticated);

      for (const conflict of [
        { ...authenticated, canonicalServerUrl: 'https://other.example.test' },
        { ...authenticated, endpoints: [{ ...authenticated.endpoints[0], endpointId: 'c'.repeat(64) }] },
        { ...authenticated, endpoints: [{ ...authenticated.endpoints[0], directAddresses: ['192.0.2.2:42000'] }] },
        { ...publicDescriptor, endpoints: [{ ...endpoint, relayUrls: ['https://other-relay.example.test/'] }] },
        { ...publicDescriptor, endpoints: [endpoint, endpoint] },
      ]) {
        await expect(adopt(conflict)).rejects.toMatchObject({ code: 'home_descriptor_conflict' });
        expect((await getServerProfile(initial.profile.id)).homeConnectionDescriptor).toEqual(authenticated);
      }
    });
  });

  it('adopts the complete exact route generation without retaining omitted private fields or moving credentials', async () => {
    await withTempDir('happier-cli-home-identity-route-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      vi.resetModules();
      const { addServerProfile, adoptServerProfileHomeConnectionDescriptor, listServerProfiles } = await import('./serverProfiles');
      const original = await addServerProfile({
        name: 'Studio', serverUrl: 'https://old.example.test', webappUrl: 'https://app.example.test', use: true,
      });
      const profileIds = (await listServerProfiles()).map(profile => profile.id).sort();
      const credentialDir = join(homeDir, 'servers', original.id);
      mkdirSync(credentialDir, { recursive: true });
      await import('node:fs/promises').then(({ writeFile }) => writeFile(join(credentialDir, 'access.key'), 'immutable-owner'));
      const first = {
        v: 1 as const, homeServerIdentityId: 'srv_studio_home', canonicalServerUrl: 'https://old.example.test', revision: 1,
        endpoints: [{ kind: 'iroh' as const, endpointId: 'b'.repeat(64), directAddresses: ['10.0.0.2:7777'] }],
      };
      await adoptServerProfileHomeConnectionDescriptor({ descriptor: first, expectedProfileId: original.id, observation: 'exact' });
      const settingsPath = join(homeDir, 'settings.json');
      const preferences = await readFile(settingsPath, 'utf8');
      const updated = await adoptServerProfileHomeConnectionDescriptor({
        descriptor: {
          ...first,
          canonicalServerUrl: 'https://new.example.test',
          revision: 2,
          endpoints: [{ kind: 'iroh', endpointId: 'b'.repeat(64), relayUrls: ['https://relay.example.test/'] }],
        },
        observation: 'exact',
      });

      expect(updated.profile).toMatchObject({ id: original.id, serverUrl: 'https://new.example.test' });
      expect(await readFile(settingsPath, 'utf8')).toBe(preferences);
      const { readActiveServerFromSettingsFile } = await import('@/configuration/serverSelection');
      expect(readActiveServerFromSettingsFile(settingsPath)?.servers[original.id]?.serverUrl).toBe('https://new.example.test');
      expect(updated.profile.homeConnectionDescriptor?.endpoints).toEqual([{
        kind: 'iroh', endpointId: 'b'.repeat(64), relayUrls: ['https://relay.example.test/'],
      }]);
      expect((await listServerProfiles()).map(profile => profile.id).sort()).toEqual(profileIds);
      expect(await readFile(join(credentialDir, 'access.key'), 'utf8')).toBe('immutable-owner');
    });
  });

  it('keeps established exact routes over advisory Directory updates and promotes the same profile after exact observation', async () => {
    await withTempDir('happier-cli-home-advisory-route-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      vi.resetModules();
      const { adoptServerProfileHomeConnectionDescriptor } = await import('./serverProfiles');
      const exact = {
        v: 1 as const, homeServerIdentityId: 'srv_advisory_home', canonicalServerUrl: 'https://exact.example.test', revision: 1,
        endpoints: [{ kind: 'https' as const, url: 'https://exact.example.test' }],
      };
      const created = await adoptServerProfileHomeConnectionDescriptor({ descriptor: exact, suggestedName: 'Studio', observation: 'exact' });
      const directory = {
        ...exact, canonicalServerUrl: 'https://directory.example.test', revision: 2,
        endpoints: [{ kind: 'https' as const, url: 'https://directory.example.test' }],
      };

      const ignored = await adoptServerProfileHomeConnectionDescriptor({ descriptor: directory, observation: 'advisory' });
      expect(ignored).toMatchObject({ outcome: 'stale', profile: { id: created.profile.id, serverUrl: exact.canonicalServerUrl } });

      const advisoryOnly = await adoptServerProfileHomeConnectionDescriptor({
        descriptor: { ...directory, homeServerIdentityId: 'srv_new_directory_home' },
        suggestedName: 'Directory Home',
        observation: 'advisory',
      });
      expect(advisoryOnly.profile.homeConnectionDescriptorAuthority).toBe('advisory');

      const promoted = await adoptServerProfileHomeConnectionDescriptor({ descriptor: directory, expectedProfileId: created.profile.id, observation: 'exact' });
      expect(promoted.profile).toMatchObject({ id: created.profile.id, serverUrl: directory.canonicalServerUrl, homeConnectionDescriptorAuthority: 'exact' });
    });
  });

  it('keeps URL-equal identity-distinct Homes separate and never copies credentials by URL', async () => {
    await withTempDir('happier-cli-home-url-distinct-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      vi.resetModules();
      const { adoptServerProfileHomeConnectionDescriptor, listServerProfiles,
        upsertServerProfileByUrl, setServerProfileEndpointsById, getServerProfile,
        readExactServerProfileForHomeIdentity } = await import('./serverProfiles');
      const base = { v: 1 as const, canonicalServerUrl: 'https://shared.example.test', revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://shared.example.test' }] };
      const first = await adoptServerProfileHomeConnectionDescriptor({
        descriptor: { ...base, homeServerIdentityId: 'srv_home_alpha' }, suggestedName: 'Alpha', observation: 'exact',
      });
      const firstCredentialDir = join(homeDir, 'servers', first.profile.id);
      mkdirSync(firstCredentialDir, { recursive: true });
      await import('node:fs/promises').then(({ writeFile }) => writeFile(join(firstCredentialDir, 'access.key'), 'alpha-secret'));
      const second = await adoptServerProfileHomeConnectionDescriptor({
        descriptor: { ...base, homeServerIdentityId: 'srv_home_beta' }, suggestedName: 'Alpha', observation: 'exact',
      });

      expect(second.profile.id).not.toBe(first.profile.id);
      expect(await readExactServerProfileForHomeIdentity('srv_home_beta')).toMatchObject({ id: second.profile.id });
      expect(await readExactServerProfileForHomeIdentity('Alpha')).toBeNull();
      await expect(adoptServerProfileHomeConnectionDescriptor({
        descriptor: second.profile.homeConnectionDescriptor!, expectedProfileId: first.profile.id, observation: 'exact',
      })).rejects.toMatchObject({ code: 'identity_mismatch' });
      expect((await listServerProfiles()).filter((profile) => profile.serverUrl === 'https://shared.example.test')).toHaveLength(2);
      expect(existsSync(join(homeDir, 'servers', second.profile.id, 'access.key'))).toBe(false);
      expect(await readFile(join(firstCredentialDir, 'access.key'), 'utf8')).toBe('alpha-secret');

      const urlOnly = await upsertServerProfileByUrl({ name: 'custom', serverUrl: base.canonicalServerUrl,
        localServerUrl: 'http://127.0.0.1:48540', webappUrl: base.canonicalServerUrl, use: true });
      expect([first.profile.id, second.profile.id]).not.toContain(urlOnly.id);
      expect(existsSync(join(homeDir, 'servers', urlOnly.id, 'access.key'))).toBe(false);
      const updated = await setServerProfileEndpointsById({ id: first.profile.id, serverUrl: base.canonicalServerUrl,
        localServerUrl: 'http://127.0.0.1:48540', webappUrl: base.canonicalServerUrl, use: true });
      expect(updated.id).toBe(first.profile.id);
      expect(updated.homeConnectionDescriptor).toEqual(first.profile.homeConnectionDescriptor);
      expect((await getServerProfile(second.profile.id)).localServerUrl).toBeUndefined();
      expect(await readFile(join(firstCredentialDir, 'access.key'), 'utf8')).toBe('alpha-secret');
    });
  });

  it('reports duplicate identity as a typed conflict without mutating settings or credentials', async () => {
    await withTempDir('happier-cli-home-identity-conflict-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
      vi.resetModules();
      const { addServerProfile, adoptServerProfileHomeConnectionDescriptor, findServerProfileIdentityConflicts } = await import('./serverProfiles');
      const { updateSettings } = await import('@/persistence');
      const one = await addServerProfile({ name: 'One', serverUrl: 'https://one.example.test', webappUrl: 'https://one.example.test' });
      const two = await addServerProfile({ name: 'Two', serverUrl: 'https://two.example.test', webappUrl: 'https://two.example.test' });
      const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_duplicate_home', canonicalServerUrl: 'https://one.example.test', revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://one.example.test' }] };
      await updateSettings((current) => ({ ...current, servers: {
        ...current.servers,
        [one.id]: { ...current.servers![one.id], homeConnectionDescriptor: descriptor },
        [two.id]: { ...current.servers![two.id], homeConnectionDescriptor: { ...descriptor, canonicalServerUrl: 'https://two.example.test', endpoints: [{ kind: 'https', url: 'https://two.example.test' }] } },
      } }));
      const before = await readFile(join(homeDir, 'settings.json'), 'utf8');

      await expect(adoptServerProfileHomeConnectionDescriptor({ descriptor: { ...descriptor, revision: 2 }, observation: 'exact' }))
        .rejects.toMatchObject({ code: 'duplicate_identity', homeServerIdentityId: 'srv_duplicate_home' });
      expect(await readFile(join(homeDir, 'settings.json'), 'utf8')).toBe(before);
      expect(await findServerProfileIdentityConflicts()).toEqual([{ homeServerIdentityId: 'srv_duplicate_home', profileIds: [one.id, two.id] }]);
    });
  });

  it('fails closed on a present-invalid descriptor without URL merge, descriptor erasure, or credential copy', async () => {
    await withTempDir('happier-cli-corrupt-home-descriptor-', async (homeDir) => {
      const serverUrl = 'https://corrupt.example.test';
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });
      vi.resetModules();
      const { updateSettings } = await import('@/persistence');
      const { upsertServerProfileByUrl } = await import('./serverProfiles');
      await updateSettings((current) => ({
        ...current,
        servers: {
          ...current.servers,
          corrupt: {
            id: 'corrupt',
            name: 'Corrupt Home',
            serverUrl,
            webappUrl: serverUrl,
            createdAt: 1,
            updatedAt: 1,
            homeConnectionDescriptor: {
              v: 1,
              homeServerIdentityId: 'srv_corrupt_home',
              canonicalServerUrl: serverUrl,
              revision: 1,
              endpoints: [{ kind: 'https', url: serverUrl }],
              unknownAuthority: true,
            },
          },
        },
      }));
      const derivedCredentialDir = join(homeDir, 'servers', deriveServerIdFromUrl(serverUrl));
      mkdirSync(derivedCredentialDir, { recursive: true });
      await import('node:fs/promises').then(({ writeFile }) => writeFile(
        join(derivedCredentialDir, 'access.key'),
        'must-not-copy',
      ));
      const settingsPath = join(homeDir, 'settings.json');
      const before = await readFile(settingsPath, 'utf8');

      await expect(upsertServerProfileByUrl({
        name: 'Corrupt Home',
        serverUrl,
        webappUrl: serverUrl,
        use: true,
      })).rejects.toMatchObject({ code: 'invalid_home_descriptor', profileId: 'corrupt' });

      expect(await readFile(settingsPath, 'utf8')).toBe(before);
      expect(existsSync(join(homeDir, 'servers', 'corrupt', 'access.key'))).toBe(false);
    });
  });

  it('refuses to remove the active server profile unless forced', async () => {
    await withTempDir('happier-cli-servers-remove-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile, getActiveServerProfile, removeServerProfile, setServerProfileEndpointsById } = await import('./serverProfiles');

      // This covers retained Cloud profiles; fresh build defaults no longer create one (4cb6c60bd1).
      await setServerProfileEndpointsById({ id: 'cloud', serverUrl: 'https://api.happier.dev',
        webappUrl: 'https://cloud.happier.dev', use: true });

      await addServerProfile({
        name: 'selfhost',
        serverUrl: 'https://stack.example.test',
        webappUrl: 'https://app.example.test',
        use: true,
      });

      expect((await getActiveServerProfile()).id).toBe('selfhost');

      const out = await removeServerProfile('selfhost');
      expect(out.removed.id).toBe('selfhost');
      expect(out.active!.id).toBe('cloud');
    });
  });

  it('leaves no server active after removing the active one when no Cloud profile is saved', async () => {
    await withTempDir('happier-cli-servers-remove-last-', async (homeDir) => {
      envScope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });

      vi.resetModules();
      const { addServerProfile, getActiveServerProfile, listServerProfiles, removeServerProfile } = await import('./serverProfiles');
      const added = await addServerProfile({ name: 'selfhost', serverUrl: 'https://stack.example.test',
        webappUrl: 'https://app.example.test', use: true });

      expect(await removeServerProfile(added.id)).toMatchObject({ removed: { id: added.id }, active: null });
      expect(await getActiveServerProfile({ required: false })).toBeNull();
      expect(await listServerProfiles()).toEqual([]);
    });
  });

  it('can resolve a server profile by name without changing the active server', async () => {
    await withTempDir('happier-cli-servers-resolve-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile, getActiveServerProfile, getServerProfile } = await import('./serverProfiles');

      await addServerProfile({
        name: 'selfhost',
        serverUrl: 'https://stack.example.test',
        webappUrl: 'https://app.example.test',
        use: true,
      });

      expect((await getActiveServerProfile()).id).toBe('selfhost');
      expect((await getServerProfile('SelfHost')).id).toBe('selfhost');
      expect((await getActiveServerProfile()).id).toBe('selfhost');
    });
  });

  it('can resolve a server profile by relay URL without changing the active server', async () => {
    await withTempDir('happier-cli-servers-resolve-url-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile, getActiveServerProfile, getServerProfile } = await import('./serverProfiles');

      await addServerProfile({
        name: 'remote-dev-tui',
        serverUrl: 'http://127.0.0.1:52753',
        webappUrl: 'http://127.0.0.1:52753',
        use: true,
      });

      expect((await getActiveServerProfile()).id).toBe('remote-dev-tui');
      expect((await getServerProfile('http://127.0.0.1:52753/')).id).toBe('remote-dev-tui');
      expect((await getActiveServerProfile()).id).toBe('remote-dev-tui');
    });
  });

  it('refuses to create a server profile with reserved name "cloud"', async () => {
    await withTempDir('happier-cli-servers-reserved-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile } = await import('./serverProfiles');

      await expect(
        addServerProfile({
          name: 'cloud',
          serverUrl: 'https://stack.example.test',
          webappUrl: 'https://app.example.test',
        }),
      ).rejects.toThrow(/reserved/i);
    });
  });

  it('sanitizes profile ids to filesystem-safe values', async () => {
    await withTempDir('happier-cli-servers-sanitize-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile } = await import('./serverProfiles');

      const created = await addServerProfile({
        name: '../../escape',
        serverUrl: 'https://stack.example.test',
        webappUrl: 'https://app.example.test',
        use: true,
      });

      expect(created.id).toMatch(/^[A-Za-z0-9._-]+$/);
      expect(created.id.includes('/')).toBe(false);
      expect(created.id.includes('\\')).toBe(false);
      expect(created.id).not.toBe('.');
      expect(created.id).not.toBe('..');
    });
  });

  it('upserts an existing profile when the comparable relay URL already exists', async () => {
    await withTempDir('happier-cli-servers-upsert-url-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile, listServerProfiles, upsertServerProfileByUrl } = await import('./serverProfiles');

      const created = await addServerProfile({
        name: 'selfhost',
        serverUrl: 'https://stack.example.test/relay',
        webappUrl: 'https://app.example.test',
        use: false,
      });
      const profileIds = (await listServerProfiles()).map(profile => profile.id).sort();

      const updated = await upsertServerProfileByUrl({
        name: 'custom',
        serverUrl: 'https://STACK.example.test:443/relay/',
        localServerUrl: 'http://127.0.0.1:3012',
        webappUrl: 'https://app.example.test',
        use: true,
      });

      expect(updated.id).toBe(created.id);
      expect(updated.localServerUrl).toBe('http://127.0.0.1:3012');
      expect((await listServerProfiles()).map(profile => profile.id).sort()).toEqual(profileIds);
    });
  });

  it('refreshes one named profile endpoint without mutating other profiles or server-scoped settings', async () => {
    await withTempDir('happier-cli-servers-set-endpoints-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const {
        addServerProfile,
        getActiveServerProfile,
        getServerProfile,
        setServerProfileEndpointsById,
      } = await import('./serverProfiles');
      const { updateSettings } = await import('@/persistence');

      const stackProfile = await addServerProfile({
        name: 'stack-agent-qa',
        serverUrl: 'http://127.0.0.1:3012',
        localServerUrl: 'http://127.0.0.1:3012',
        webappUrl: 'http://localhost:3012',
        use: true,
      });
      const userProfile = await addServerProfile({
        name: 'user-relay',
        serverUrl: 'https://user.example.test',
        webappUrl: 'https://app.user.example.test',
        use: false,
      });
      await updateSettings((current) => {
        const servers = current.servers;
        if (!servers) {
          throw new Error('Expected server profiles to exist after adding test profiles');
        }
        return {
          ...current,
          servers: {
            ...servers,
            [stackProfile.id]: { ...servers[stackProfile.id], preservedStackField: 'keep-stack' },
            [userProfile.id]: { ...servers[userProfile.id], preservedUserField: 'keep-user' },
          },
        };
      });

      await updateMachineRegistration(() => ({ machineId: 'stack-machine' }), stackProfile.id);
      await updateMachineRegistration(() => ({ machineId: 'user-machine' }), userProfile.id);
      const updated = await setServerProfileEndpointsById({
        id: stackProfile.id,
        serverUrl: 'http://127.0.0.1:3010',
        localServerUrl: 'http://127.0.0.1:3010',
        webappUrl: 'http://localhost:3010',
        use: true,
      });

      expect(updated).toMatchObject({
        id: stackProfile.id,
        serverUrl: 'http://127.0.0.1:3010',
        webappUrl: 'http://localhost:3010',
      });
      expect((await getActiveServerProfile()).id).toBe(stackProfile.id);
      expect(await getServerProfile(userProfile.id)).toMatchObject({
        id: userProfile.id,
        serverUrl: 'https://user.example.test',
        webappUrl: 'https://app.user.example.test',
      });

      const raw = JSON.parse(await readFile(join(homeDir, 'settings.json'), 'utf-8'));
      expect(raw.servers[stackProfile.id]).toMatchObject({ preservedStackField: 'keep-stack' });
      expect(raw.servers[userProfile.id]).toMatchObject({ preservedUserField: 'keep-user' });
      await expect(readMachineRegistration(stackProfile.id)).resolves.toMatchObject({ machineId: 'stack-machine' });
      await expect(readMachineRegistration(userProfile.id)).resolves.toMatchObject({ machineId: 'user-machine' });
    });
  });

  it('clears a split local URL when the canonical relay URL becomes local again', async () => {
    await withTempDir('happier-cli-servers-upsert-clear-local-url-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      const { addServerProfile, upsertServerProfileByUrl } = await import('./serverProfiles');
      await addServerProfile({
        name: 'selfhost',
        serverUrl: 'https://stack.example.test',
        localServerUrl: 'http://127.0.0.1:3012',
        webappUrl: 'https://stack.example.test',
        use: true,
      });

      const preserved = await upsertServerProfileByUrl({
        name: 'selfhost',
        serverUrl: 'https://stack.example.test',
        webappUrl: 'https://stack.example.test',
        use: true,
      });
      expect(preserved.localServerUrl).toBe('http://127.0.0.1:3012');

      const updated = await upsertServerProfileByUrl({
        name: 'selfhost',
        serverUrl: 'http://127.0.0.1:3012',
        localServerUrl: 'http://127.0.0.1:3012',
        webappUrl: 'http://127.0.0.1:3012',
        use: true,
      });

      expect(updated.serverUrl).toBe('http://127.0.0.1:3012');
      expect(updated.localServerUrl).toBeUndefined();
    });
  });

  it.each([
    { destinationHasState: false, name: 'VM A self-host preview' },
    { destinationHasState: true, name: 'VM A self-host preview' },
    { destinationHasState: false, name: 'constructor' },
  ])('adopts env-derived credentials and state only into an empty named profile ($name, state: $destinationHasState)', async ({ destinationHasState, name }) => {
    await withTempDir('happier-cli-servers-migrate-access-key-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: 'http://127.0.0.1:3005',
        HAPPIER_WEBAPP_URL: 'http://localhost:33005',
      });

      vi.resetModules();
      reloadConfiguration();

      const machineKey = new Uint8Array(32).fill(8);
      await writeCredentialsDataKey({
        token: 'token_super_secret',
        publicKey: deriveBoxPublicKeyFromSeed(machineKey),
        machineKey,
      });
      expect(await readCredentials()).not.toBeNull();
      const envDerivedServerId = configuration.activeServerId;
      expect(envDerivedServerId).toBe(deriveServerIdFromUrl('http://127.0.0.1:3005'));
      expect(existsSync(join(homeDir, 'servers', envDerivedServerId, 'access.key'))).toBe(true);

      const adoptedState = {
        machineId: 'machine-adopted',
        machineIdByAccountId: { 'account-adopted': 'machine-adopted' },
        accountId: 'account-adopted',
        confirmedByServer: true,
        replacementCandidates: { 'account-adopted': { machineId: 'machine-before-adoption', replacementReason: 'reauth', createdAt: 1 } },
      } satisfies MachineRegistration;
      const targetId = deriveServerIdFromName(name);
      await updateSettings((current) => ({
        ...current,
        ...(name === 'constructor' ? { servers: { ...current.servers, [targetId]: { id: targetId, name, serverUrl: 'http://localhost:33005', localServerUrl: 'http://127.0.0.1:3005', webappUrl: 'http://localhost:33005', createdAt: 0, updatedAt: 0 } } } : {}),
      }));
      await updateMachineRegistration(() => adoptedState, envDerivedServerId);
      if (destinationHasState) await updateMachineRegistration(() => ({ machineId: 'machine-existing' }), targetId);

      await writeAccountChangesCursor('account-adopted', 42);

      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      reloadConfiguration();

      const { upsertServerProfileByUrl } = await import('./serverProfiles');

      const created = await upsertServerProfileByUrl({
        name,
        serverUrl: 'http://localhost:33005',
        localServerUrl: 'http://127.0.0.1:3005',
        webappUrl: 'http://localhost:33005',
        use: true,
      });

      expect(created.id).not.toBe(envDerivedServerId);
      expect(created.id).toBe(targetId);
      reloadConfiguration();
      expect(existsSync(join(homeDir, 'servers', created.id, 'access.key'))).toBe(!destinationHasState);
      const cursors = await readAccountChangesCursors();
      expect(cursors[envDerivedServerId]).toEqual({ 'account-adopted': 42 });
      expect(cursors[created.id]).toEqual(destinationHasState ? undefined : { 'account-adopted': 42 });
      await expect(readMachineRegistration(created.id)).resolves.toEqual(
        destinationHasState ? { machineId: 'machine-existing' } : adoptedState,
      );
      await expect(readMachineRegistration(envDerivedServerId)).resolves.toEqual(adoptedState);
    });
  });

  it('adopts an alpha CLI sign-in into the named profile in the alpha home', async () => {
    await withTempDir('happier-alpha-server-profile-', async (home) => {
      vi.stubEnv('HOME', home);
      vi.stubEnv('USERPROFILE', home);
      vi.stubEnv('HAPPIER_STACK_CLI_HOME_DIR', undefined);
      vi.stubEnv('HAPPIER_PUBLIC_RELEASE_CHANNEL', 'alpha');
      const serverUrl = 'http://127.0.0.1:31005';
      const sourceId = deriveServerIdFromUrl(serverUrl);
      const targetId = deriveServerIdFromName('alpha local Home');
      const alphaHome = join(home, '.happier-alpha');
      const stableHome = join(home, '.happier');
      vi.resetModules();
      const { reloadConfiguration } = await import('@/configuration');
      const { readStoredCredentialsForServerId, writeCredentialsDataKey } = await import('@/persistence');
      const { setHappyHomeReleaseRing } = await import('@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel');
      const previous = setHappyHomeReleaseRing('alpha');
      try {
        for (const [folder, byte] of [[stableHome, 7], [alphaHome, 8]] as const) {
          envScope.patch({ HAPPIER_HOME_DIR: folder, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: serverUrl, HAPPIER_WEBAPP_URL: serverUrl });
          reloadConfiguration();
          const machineKey = new Uint8Array(32).fill(byte);
          await writeCredentialsDataKey({ token: `token-${byte}`, publicKey: deriveBoxPublicKeyFromSeed(machineKey), machineKey });
        }
        const stableKeyPath = join(stableHome, 'servers', sourceId, 'access.key');
        const stableBefore = await readFile(stableKeyPath, 'utf8');
        envScope.patch({ HAPPIER_HOME_DIR: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
        reloadConfiguration();
        const { upsertServerProfileByUrl } = await import('./serverProfiles');
        const created = await upsertServerProfileByUrl({
          name: 'alpha local Home', serverUrl: 'http://localhost:33005', localServerUrl: serverUrl,
          webappUrl: 'http://localhost:33005', use: true,
        });
        expect(created.id).toBe(targetId);
        reloadConfiguration();
        expect(await readStoredCredentialsForServerId(targetId)).toMatchObject({ token: 'token-8' });
        expect(await readFile(stableKeyPath, 'utf8')).toBe(stableBefore);
        expect(existsSync(join(stableHome, 'servers', targetId))).toBe(false);
      } finally {
        setHappyHomeReleaseRing(previous);
        vi.unstubAllEnvs();
      }
    });
  });

  it('migrates server-scoped access.key from legacy env-derived serverId when selecting a named profile', async () => {
    await withTempDir('happier-cli-servers-migrate-access-key-legacy-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: 'http://127.0.0.1:3005',
        HAPPIER_WEBAPP_URL: 'http://localhost:33005',
      });

      vi.resetModules();
      reloadConfiguration();

      const machineKey = new Uint8Array(32).fill(8);
      await writeCredentialsDataKey({
        token: 'token_super_secret',
        publicKey: deriveBoxPublicKeyFromSeed(machineKey),
        machineKey,
      });
      expect(await readCredentials()).not.toBeNull();

      const newEnvDerivedServerId = configuration.activeServerId;
      const legacyEnvDerivedServerId = deriveLegacyEnvServerIdFromUrl('http://127.0.0.1:3005');
      expect(newEnvDerivedServerId).not.toBe(legacyEnvDerivedServerId);

      const newKeyPath = join(homeDir, 'servers', newEnvDerivedServerId, 'access.key');
      const legacyKeyPath = join(homeDir, 'servers', legacyEnvDerivedServerId, 'access.key');
      expect(existsSync(newKeyPath)).toBe(true);
      mkdirSync(join(homeDir, 'servers', legacyEnvDerivedServerId), { recursive: true, mode: 0o700 });
      renameSync(newKeyPath, legacyKeyPath);
      expect(existsSync(newKeyPath)).toBe(false);
      expect(existsSync(legacyKeyPath)).toBe(true);

      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      reloadConfiguration();

      const { upsertServerProfileByUrl } = await import('./serverProfiles');
      const created = await upsertServerProfileByUrl({
        name: 'VM A self-host preview',
        serverUrl: 'http://localhost:33005',
        localServerUrl: 'http://127.0.0.1:3005',
        webappUrl: 'http://localhost:33005',
        use: true,
      });

      reloadConfiguration();
      expect(existsSync(join(homeDir, 'servers', created.id, 'access.key'))).toBe(true);
      expect(await readCredentials()).not.toBeNull();
    });
  });

  it('migrates server-scoped access.key when upserting an existing profile that lacks credentials', async () => {
    await withTempDir('happier-cli-servers-migrate-access-key-upsert-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      reloadConfiguration();

      const { addServerProfile, upsertServerProfileByUrl } = await import('./serverProfiles');
      const existing = await addServerProfile({
        name: 'VM A self-host preview',
        serverUrl: 'http://localhost:33005',
        localServerUrl: 'http://127.0.0.1:3005',
        webappUrl: 'http://localhost:33005',
        use: false,
      });

      expect(existsSync(join(homeDir, 'servers', existing.id, 'access.key'))).toBe(false);

      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: 'http://127.0.0.1:3005',
        HAPPIER_WEBAPP_URL: 'http://localhost:33005',
      });

      vi.resetModules();
      reloadConfiguration();

      const machineKey = new Uint8Array(32).fill(8);
      await writeCredentialsDataKey({
        token: 'token_super_secret',
        publicKey: deriveBoxPublicKeyFromSeed(machineKey),
        machineKey,
      });
      expect(await readCredentials()).not.toBeNull();
      const envDerivedServerId = configuration.activeServerId;
      expect(existsSync(join(homeDir, 'servers', envDerivedServerId, 'access.key'))).toBe(true);

      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      reloadConfiguration();

      await upsertServerProfileByUrl({
        name: 'VM A self-host preview',
        serverUrl: 'http://localhost:33005',
        localServerUrl: 'http://127.0.0.1:3005',
        webappUrl: 'http://localhost:33005',
        use: true,
      });

      reloadConfiguration();
      expect(existsSync(join(homeDir, 'servers', existing.id, 'access.key'))).toBe(true);
      expect(await readCredentials()).not.toBeNull();
    });
  });

  it('copies access.key from env-derived serverId when selecting a matching named profile', async () => {
    await withTempDir('happier-cli-servers-migrate-access-key-select-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: 'http://127.0.0.1:3005',
        HAPPIER_WEBAPP_URL: 'http://localhost:33005',
      });

      vi.resetModules();
      reloadConfiguration();

      const machineKey = new Uint8Array(32).fill(8);
      await writeCredentialsDataKey({
        token: 'token_super_secret',
        publicKey: deriveBoxPublicKeyFromSeed(machineKey),
        machineKey,
      });
      const envDerivedServerId = configuration.activeServerId;
      expect(existsSync(join(homeDir, 'servers', envDerivedServerId, 'access.key'))).toBe(true);

      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      reloadConfiguration();

      const { addServerProfile, upsertServerProfileByUrl } = await import('./serverProfiles');
      const named = await addServerProfile({
        name: 'VM A self-host preview',
        serverUrl: 'http://localhost:33005',
        localServerUrl: 'http://127.0.0.1:3005',
        webappUrl: 'http://localhost:33005',
        use: false,
      });

      expect(existsSync(join(homeDir, 'servers', named.id, 'access.key'))).toBe(false);

      await upsertServerProfileByUrl({
        name: 'VM A self-host preview',
        serverUrl: 'http://localhost:33005',
        localServerUrl: 'http://127.0.0.1:3005',
        webappUrl: 'http://localhost:33005',
        use: true,
      });

      reloadConfiguration();
      expect(await readCredentials()).not.toBeNull();
      expect(existsSync(join(homeDir, 'servers', named.id, 'access.key'))).toBe(true);
    });
  });

  it('copies access.key from env-derived serverId when using a named profile by id', async () => {
    await withTempDir('happier-cli-servers-migrate-access-key-use-', async (homeDir) => {
      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: 'http://127.0.0.1:3005',
        HAPPIER_WEBAPP_URL: 'http://localhost:33005',
      });

      vi.resetModules();
      reloadConfiguration();

      const machineKey = new Uint8Array(32).fill(8);
      await writeCredentialsDataKey({
        token: 'token_super_secret',
        publicKey: deriveBoxPublicKeyFromSeed(machineKey),
        machineKey,
      });
      const envDerivedServerId = configuration.activeServerId;
      expect(existsSync(join(homeDir, 'servers', envDerivedServerId, 'access.key'))).toBe(true);

      envScope.patch({
        HAPPIER_HOME_DIR: homeDir,
        HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: undefined,
      });

      vi.resetModules();
      reloadConfiguration();

      const { addServerProfile, useServerProfile } = await import('./serverProfiles');
      const named = await addServerProfile({
        name: 'VM A self-host preview',
        serverUrl: 'http://localhost:33005',
        localServerUrl: 'http://127.0.0.1:3005',
        webappUrl: 'http://localhost:33005',
        use: false,
      });

      expect(existsSync(join(homeDir, 'servers', named.id, 'access.key'))).toBe(false);

      await useServerProfile(named.id);

      reloadConfiguration();
      expect(await readCredentials()).not.toBeNull();
      expect(existsSync(join(homeDir, 'servers', named.id, 'access.key'))).toBe(true);
    });
  });
});
