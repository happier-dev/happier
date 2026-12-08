import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { handleActionsCommand } from './actions';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { AccountSettingsV2UpdateRequestSchema, TeamCreateInputV1Schema, type AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol';
import { emptyConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';

afterEach(() => {
  vi.restoreAllMocks();
  resetActiveAccountSettingsSnapshotForTests();
  process.exitCode = undefined;
});

it('keeps unavailable automation notices beside the generic CLI native result', async () => {
  installAxiosRequestMethodAdapter();
  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output += String(chunk);
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', session: 'fixture-terminal-enrollment' })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null };
  const profile = await seedTestServerProfile({ id: 'notice-home', homeId: 'srv_notice_home', serverUrl: 'https://notice.example.test' });
  let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: {} };
  let version = 0;
  // Home HTTP is the boundary; command parsing, index admission and Account mutation remain real.
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/automations/actions/index') throw Object.assign(new Error('private network details'), { code: 'seed_unavailable' });
    if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: version, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (path === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: {
      status: 'present', revision: 1, content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') },
    } };
    if (path === '/v2/account/settings') return { status: 200, data: { content, version } };
    throw new Error(`Unexpected HTTP read: ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    expect(new URL(String(url)).pathname).toBe('/v2/account/settings');
    const request = AccountSettingsV2UpdateRequestSchema.parse(body);
    expect(request.expectedVersion).toBe(version);
    if (!request.content) throw new Error('Missing settings content');
    content = request.content;
    return { status: 200, data: { success: true, version: ++version } };
  });
  const preference = { anchor: 'spaces.enabled', value: true };
  await handleActionsCommand(['invoke', 'settings.set', '--input-json', JSON.stringify(preference),
    '--server-id', profile.id, '--json'], { readCredentialsFn: async () => credentials,
    readCredentialsForServerIdFn: async () => credentials, getServerProfileFn: async () => profile });
  expect(JSON.parse(output), output).toMatchObject({ ok: true, data: preference,
    automationNotices: [{ code: 'action_automations_not_checked' }] });
  expect(output).not.toContain('private network details');
});

it('admits the same qualified widget Home through ambient and explicit generic Action invocation', async () => {
  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output += String(chunk);
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  // Credentials, saved profiles and HTTP are the external boundaries. The
  // generic command, credential target, executor and widget admission stay real.
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', session: 'fixture-terminal-enrollment' })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null };
  // The saved Home is persisted at the settings boundary: Action target resolution
  // reads the exact Home identity back from it rather than from the injected profile read.
  const profile = await seedTestServerProfile({ id: 'profile-a', homeId: 'srv_home_a', serverUrl: 'https://home-a.example.test' });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/profile') return { status: 200, data: { id: 'owner' } };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
    return { status: 404 };
  });
  const deps = {
    readCredentialsFn: async () => credentials,
    readCredentialsForServerIdFn: async () => credentials,
    getServerProfileFn: async () => profile,
  };
  const invoke = async (serverId: string, selector: readonly string[]) => {
    output = '';
    await handleActionsCommand(['invoke', 'widgets.item.list', '--input-json', JSON.stringify({
      surface: { serverId, accountId: 'owner', owner: { kind: 'home' } },
    }), ...selector, '--json'], deps);
    return JSON.parse(output) as unknown;
  };
  const explicit = await invoke('srv_home_a', ['--server-id', profile.id]);
  expect(explicit).toMatchObject({ ok: true, data: { instances: expect.any(Array) } });
  const ambient = await invoke('srv_home_a', []);
  expect(ambient, JSON.stringify(ambient))
    .toEqual(explicit);
  expect(await invoke('srv_other_home', []))
    .toMatchObject({ ok: false, error: { code: 'server_target_mismatch' } });
});

it.each([
  { projection: 'authenticated', expected: 'action_disabled' },
  { projection: 'public only', expected: 'server_identity_unavailable' },
  { projection: 'conflicting descriptor', expected: 'server_identity_unavailable' },
])('requires an authenticated Home identity for Team creation before a profile is saved ($projection)', async ({ projection, expected }) => {
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE']);
  try {
    await withTempDir('happier-action-team-home-', async homeDir => {
      const endpoint = 'https://team-home.example.test';
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: endpoint, HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_WEBAPP_URL: endpoint, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_TOKEN: undefined,
        HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined });
      reloadConfiguration();
      const accountId = 'c2ad2057-b166-4fc7-baf1-27f225dacab7';
      const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId, session: 'fixture-terminal-enrollment' })).toString('base64url')}.signature`;
      await writeCredentialsTokenOnlyForServerId(configuration.activeServerId, { token });

      let output = '';
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
        output += String(chunk);
        const callback = args.find(argument => typeof argument === 'function');
        if (typeof callback === 'function') callback();
        return true;
      });
      const features = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const payload = { features: { teams: { enabled: true } },
          capabilities: { serverIdentity: { serverIdentityId: 'srv_team_home' } } };
        if (String(url) === `${endpoint}/v1/features/authenticated`) {
          expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
          if (projection === 'public only') return new Response(null, { status: 404 });
          if (projection === 'conflicting descriptor') return Response.json({ ...payload,
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: 'srv_conflicting', revision: 1,
              canonicalServerUrl: endpoint, endpoints: [{ kind: 'https', url: endpoint }] },
          });
          return Response.json(payload);
        }
        expect(String(url)).toBe(`${endpoint}/v1/features`);
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        return Response.json(payload);
      });
      installAxiosRequestMethodAdapter();
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (path === '/v2/account/settings') return { status: 200, data: { version: 1,
          content: { t: 'plain', v: { actionsSettingsV1: { v: 1, actions: { 'teams.create': { enabled: false } } } } },
        } };
        throw new Error(`Unexpected Home read: ${path}`);
      });

      const input = TeamCreateInputV1Schema.parse({ v: 1, name: 'DBW QA Team', initialOwnerAccountId: accountId,
        requestKey: '02273704-f991-4614-886f-6a1e6f798ab5' });
      await handleActionsCommand(['invoke', 'teams.create', '--server-id', configuration.activeServerId,
        '--request-id', '1d50e5f5-21d5-42ef-aa6d-5babac3dde70', '--input-json', JSON.stringify(input), '--yes', '--json']);
      expect(JSON.parse(output), output).toMatchObject({ ok: false, error: { code: expected } });
      expect(features).toHaveBeenCalled();
    });
  } finally {
    env.restore();
    reloadConfiguration();
  }
});
