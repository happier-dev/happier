import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { COMMUNITY_INDEX_ACTION_IDS_V1 as action } from '@happier-dev/protocol/actions/actionIds';
import { buildAccountDirectoryLinkHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/registries';

import { createCliAccountServiceSessionOwner } from '@/auth/accountService/cliAccountServiceSession';
import { reloadConfiguration } from '@/configuration';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createAccountServerActionDeps } from './accountServerActionDeps';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  reloadConfiguration();
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

function accountToken(accountId: string) {
  return `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
}

it('publishes the retained connected-Index edit with the requester-linked Directory session', async () => {
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-store-publisher-'));
  roots.push(happyHomeDir);
  vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
  reloadConfiguration();
  const endpoint = 'https://accounts.example.test';
  const directoryServer = 'srv_accounts_a';
  const homeUrl = 'https://requester.example.test';
  const homeServer = 'srv_requester';
  const homeAccount = 'home-requester';
  const directoryAccount = 'linked-directory-account';
  const service = { endpoint, serverIdentityId: directoryServer, canonicalServerUrl: endpoint,
    advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null } };
  const session = createCliAccountServiceSessionOwner({ happyHomeDir });
  await session.selectService(service);
  const directoryToken = accountToken(directoryAccount);
  const homeToken = accountToken(homeAccount);
  await session.replaceCredential({ service, credential: { token: directoryToken } });
  const linkUrl = homeUrl + buildAccountDirectoryLinkHttpPathV1(directoryServer);
  const mintUrl = endpoint + COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1;
  const listingUrl = endpoint + '/v1/community-index/listings/release-notes';
  const mineUrl = endpoint + '/v1/community-index/mine?slug=release-notes';
  let indexDown = false;
  const calls: Request[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const request = new Request(url, init);
    if (new URL(request.url).pathname === '/v1/features') {
      return Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }));
    }
    calls.push(request);
    if (request.url === linkUrl) return Response.json({ v: 1, issuerSubjectId: directoryAccount });
    if (request.url === mintUrl) return Response.json({ token: 'purpose-bound-publisher' });
    if (request.url === mineUrl) {
      if (indexDown) throw new TypeError('fetch failed');
      return Response.json({ listings: [] });
    }
    expect(request.url).toBe(listingUrl);
    expect(await request.json()).toEqual({ title: 'Release notes' });
    return Response.json({ slug: 'release-notes' });
  });
  const host = createAccountServerActionDeps({ token: homeToken, serverId: homeServer, serverIdentityId: homeServer, serverHttpBaseUrl: homeUrl });
  const executor = createCliActionExecutor({ token: homeToken, credentials: { token: homeToken, encryption: null },
    sessionId: 'cli-global', mode: 'plain', ctx: null, admittedAccountEncryptionMode: 'plain', accountServerActionDeps: host,
    actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({
      actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { [action.updateMetadata]: ['cli'] } },
    }) }),
  });
  const input = { slug: 'release-notes', title: 'Release notes', destination: {
    kind: 'account_service', endpoint, serverIdentityId: directoryServer, accountId: directoryAccount,
  } };
  const run = () => executor.execute(action.updateMetadata, input, { surface: 'cli' });

  await expect(run()).resolves.toMatchObject({ ok: true, result: { slug: 'release-notes' } });
  expect(calls.map(request => [request.url, request.method, request.headers.get('authorization')])).toEqual([
    [linkUrl, 'GET', `Bearer ${homeToken}`], [mintUrl, 'POST', `Bearer ${directoryToken}`],
    [listingUrl, 'PATCH', 'Bearer purpose-bound-publisher'],
  ]);
  const { title: _title, ...listing } = input;
  const readMine = () => executor.execute(action.mine, listing, { surface: 'cli' });
  calls.length = 0;
  await expect(readMine()).resolves.toMatchObject({ ok: true, result: { listings: [] } });
  expect(calls.at(-1)?.headers.get('authorization')).toBe('Bearer purpose-bound-publisher');
  // A read that never arrives changed nothing, so its failure is not an uncertain outcome.
  indexDown = true;
  await expect(readMine()).resolves.toMatchObject({ ok: false, errorCode: 'server_unreachable' });
  calls.length = 0;
  await session.replaceCredential({ service, credential: { token: accountToken('other-directory-account') } });
  await expect(run()).resolves.toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
  expect(calls).toEqual([]);
});
