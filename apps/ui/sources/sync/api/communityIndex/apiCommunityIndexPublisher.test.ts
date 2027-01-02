import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildAccountDirectoryLinkHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';
import type { CommunityIndexPublishInputV1 } from '@happier-dev/protocol/registries';

import {
  createServedHomeAccountToken,
  serveActionHomes,
  type ServedHomeRequest,
} from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

const protectedIndex = 'https://connected-index.example.test';
const certificateListener = 'http://127.0.0.1:49162';
const certificateAdmission = 'connected-index-admission';
const certificateHeader = 'x-happier-home-client-certificate-admission';
let listenerActive = false;
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
  homeClientCertificateNative: {
    async prepareBinding(address: string): Promise<HomeCertificateBindingResolution> {
      return address === protectedIndex ? { status: 'ready', bindingId: 'approved-index-certificate' } : { status: 'unbound' };
    },
    async startEndpoint() {
      listenerActive = true;
      return { handle: 'connected-index-listener', port: 49162, capability: certificateAdmission };
    },
    async stopEndpoint() { listenerActive = false; },
    async isEndpointListening() { return listenerActive; },
  },
}));

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

const {
  appealCommunityListing,
  resolveStorePublishDestinations,
  publishCommunityListingToDestination,
  readCommunityIndexPublisherPreview,
  readFollowedCommunityListings,
  readStorePublisherActionRouting,
  recordCommunityIndexUse,
  storeListingGalleryImageUrl,
  readMyCommunityListings,
  reportCommunityListing,
  updateCommunityListingMetadata,
  withdrawCommunityListing,
} = await import('./apiCommunityIndexPublisher');

function homeDestination(scope: Readonly<{ serverId: string; accountId: string }>) {
  return { kind: 'home' as const, id: `home:${scope.serverId}`, label: 'Home', scope };
}

const accountId = 'account-publisher';
const pack: CommunityIndexPublishInputV1 = {
  slug: 'line-icons',
  kind: 'asset',
  title: 'Line icons',
  summary: 'Twelve calm line icons.',
  markdownDescription: '## About\nTwelve icons.',
  galleryKeys: [],
  tags: ['icons'],
  cover: null,
  category: null,
  license: 'CC BY 4.0',
  publisherByline: 'Mika Tanaka',
  version: '3',
  payload: {
    kind: 'asset',
    version: '3',
    itemType: 'icon',
    items: [
      {
        id: 'a',
        label: 'Arrow',
        mediaType: 'image/png',
        contentBase64: 'AAAA',
      },
    ],
  },
};
const listing = {
  id: 'listing-1',
  slug: 'line-icons',
  kind: 'asset',
  status: 'restricted',
  restrictionReason: 'Includes a trademark',
  title: 'Line icons',
  summary: 'Twelve calm line icons.',
  markdownDescription: '',
  galleryKeys: [],
  tags: [],
  cover: null,
  category: null,
  license: 'CC BY 4.0',
  publisherByline: 'Mika Tanaka',
  versions: [{ version: '3', changelog: null, createdAt: 1 }],
  reportCount: 2,
} as const;

let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;
afterEach(async () => {
  await served?.dispose();
  served = null;
});

async function serve(
  route: (request: ServedHomeRequest) => Response | undefined,
  settings?: Readonly<Record<string, unknown>>,
) {
  served = await serveActionHomes({
    homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true, settings }],
    route,
  });
  return { serverId: served.homes.home!.id, accountId };
}

describe('Community Index publisher client', () => {
  it('keeps the listing gallery on the saved Home beneath its mount path', async () => {
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://gateway.example.test/managed/home', accountId, currentAccount: true }],
      route: () => undefined,
    });
    const destination = homeDestination({ serverId: served.homes.home!.id, accountId });
    const key = 'a'.repeat(64);

    expect(storeListingGalleryImageUrl(destination, pack.slug, key)).toBe(
      `https://gateway.example.test/managed/home/v1/community-index/listings/${pack.slug}/assets/${key}`,
    );
    // An Index followed by its catalog address serves the pictures from the same place.
    expect(storeListingGalleryImageUrl({ kind: 'public', catalogUrl: 'https://index.example.test/v1/community-index/catalog.json' },
      pack.slug, key)).toBe(`https://index.example.test/v1/community-index/listings/${pack.slug}/assets/${key}`);
  });

  it('keeps an invalid public listing address in the typed report outcome', async () => {
    await expect(reportCommunityListing(
      { kind: 'public', catalogUrl: 'https://foreign-community-index.test/v1/community-index/catalog.json' },
      'not a valid slug',
      { kind: 'malware', details: 'Malformed listing reference.' },
    )).resolves.toEqual({ ok: false, code: 'failed' });
  });

  it.each(['established', 'advisory'] as const)('refuses an unpublished %s Iroh Index at its own machine’s loopback address', async provenance => {
    const endpoint = 'http://localhost:3005';
    const serverIdentityId = 'srv_publisher_loopback';
    const directoryAccountId = 'directory-publisher-loopback';
    const target = { endpoint, serverIdentityId };
    const linkPath = buildAccountDirectoryLinkHttpPathV1(serverIdentityId);
    const indexRequests: string[] = [];
    const scope = await serve(request => {
      if (request.path === linkPath) return Response.json({ v: 1, issuerSubjectId: directoryAccountId });
      return undefined;
    });
    const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
    await adoptHomeProfile({
      ...(provenance === 'advisory'
        ? { source: 'account-directory' as const, descriptorAuthority: 'advisory' as const }
        : { source: 'manual' as const }),
      descriptor: {
        v: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl: endpoint, revision: 1,
        endpoints: [{ kind: 'iroh', endpointId: 'c'.repeat(64) }],
      },
    });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    await TokenStorage.accountDirectoryAuthCredentials.set(target, { token: createServedHomeAccountToken(directoryAccountId) });
    const homeBoundary = served!.fetch;
    setRuntimeFetch(async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== endpoint) return homeBoundary(input, init);
      indexRequests.push(url.pathname);
      return Response.json(url.pathname.endsWith('/publisher-credential') ? { token: 'test-publisher' } : { listings: [] });
    });
    try {
      const [destination] = resolveStorePublishDestinations({
        scope, homeCommunityIndexEnabled: false, cloudCommunityPublishEnabled: true,
        homeLabel: 'Home', accountServiceLabel: 'Community', accountServiceTarget: target,
      });
      const result = await readMyCommunityListings(destination!);
      expect(indexRequests).toEqual([]);
      expect(result).toMatchObject({ ok: false });
    } finally {
      await TokenStorage.accountDirectoryAuthCredentials.remove(target);
    }
  });

  it('refuses disabled publication before requesting a connected publisher credential', async () => {
    const cloudEndpoint = 'https://cloud.example.test';
    const cloudIdentityId = 'srv_cloud_community';
    const actionsSettingsV1 = ActionsSettingsV1Schema.parse({
      v: 1, actions: { [COMMUNITY_INDEX_ACTION_IDS_V1.publish]: { enabled: false } },
    });
    const cloudRequests: ServedHomeRequest[] = [];
    served = await serveActionHomes({
      homes: [
        { key: 'cloud', serverUrl: cloudEndpoint, serverIdentityId: cloudIdentityId, accountId, currentAccount: true },
        { key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true, settings: { actionsSettingsV1 } },
      ],
      route: request => {
        if (request.home !== 'cloud') return undefined;
        if (request.path === '/v1/account-directory/community-index/publisher-credential') {
          cloudRequests.push(request);
          return Response.json({ token: 'scoped-publisher-token' });
        }
        if (request.path === '/v1/community-index/listings') {
          cloudRequests.push(request);
          return Response.json({ slug: 'line-icons', version: '3' }, { status: 201 });
        }
        return undefined;
      },
    });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    await TokenStorage.accountDirectoryAuthCredentials.set({ endpoint: cloudEndpoint, serverIdentityId: cloudIdentityId }, {
      token: `header.${btoa(JSON.stringify({ sub: accountId }))}.sig`,
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const storage = getStorage();
    await storage.getState().activateSettingsScope(scope);
    storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1 } }));
    try {
      const [destination] = resolveStorePublishDestinations({
        scope, homeCommunityIndexEnabled: false, cloudCommunityPublishEnabled: true,
        homeLabel: 'Home', accountServiceLabel: 'Community',
        accountServiceTarget: { endpoint: cloudEndpoint, serverIdentityId: cloudIdentityId },
      });
      await expect(publishCommunityListingToDestination(destination!, pack)).resolves.toMatchObject({ ok: false, code: 'action' });
      expect(cloudRequests).toEqual([]);
    } finally {
      storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1 }) } }));
    }
  });

  it('replays the reviewed Index through the linked Directory subject and refuses a replacement subject', async () => {
    const endpoint = protectedIndex;
    const serverIdentityId = 'srv_connected_index';
    const directoryAccountId = 'directory-publisher';
    const otherAccountId = 'directory-replacement';
    const linkPath = buildAccountDirectoryLinkHttpPathV1(serverIdentityId);
    const publishPath = '/v1/community-index/listings';
    const publisherCredentialPath = '/v1/account-directory/community-index/publisher-credential';
    const seen: ServedHomeRequest[] = [];
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    served = await serveActionHomes({
      homes: [
        { key: 'index', serverUrl: endpoint, serverIdentityId, accountId: directoryAccountId, currentAccount: true },
        { key: 'home', serverUrl: 'https://requester-home.example.test', accountId, currentAccount: true },
      ],
      route: async request => {
        if (request.home === 'home') {
          const artifact = await artifacts.handle(request.url.pathname + request.url.search, {
            method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
          });
          if (artifact) return artifact;
        }
        if (request.path === linkPath) {
          expect(request).toMatchObject({ home: 'home', accountId });
          return Response.json({ v: 1, issuerSubjectId: directoryAccountId });
        }
        if (request.path === publisherCredentialPath || request.path === publishPath) seen.push(request);
        if (request.path === publisherCredentialPath) return Response.json({ token: 'linked-publisher-credential' });
        if (request.path === publishPath) return Response.json({ slug: pack.slug, version: pack.version }, { status: 201 });
        return undefined;
      },
    });
    const homeBoundary = served.fetch;
    setRuntimeFetch((input, init) => {
      const url = new URL(String(input));
      if (url.pathname !== publisherCredentialPath && url.pathname !== publishPath) return homeBoundary(input, init);
      const headers = new Headers(init?.headers);
      if (url.origin !== certificateListener || !listenerActive || headers.get(certificateHeader) !== certificateAdmission) {
        return Promise.resolve(new Response(null, { status: 400 }));
      }
      headers.delete(certificateHeader);
      return homeBoundary(new URL(url.pathname + url.search, endpoint), { ...init, headers });
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const credentialTarget = { endpoint, serverIdentityId };
    const retainedIntent = { ...pack, destination: { kind: 'account_service', ...credentialTarget, accountId: directoryAccountId } };
    const context = { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId } as const;
    const createRequest = async () => {
      const created = await createDefaultActionExecutor().execute('approval.request.create', {
        actionId: COMMUNITY_INDEX_ACTION_IDS_V1.publish, actionArgs: retainedIntent,
        summary: 'Publish Line icons to the connected Index', createdBy: { surface: 'system' },
      }, context);
      if (!created.ok) throw new Error(created.error);
      const { artifactId } = created.result as { artifactId: string };
      expect(ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(artifactId)!))).toMatchObject({
        status: 'open', actionArgs: retainedIntent,
      });
      return artifactId;
    };
    const approve = async (artifactId: string) => {
      // A fresh executor reads the stored intent through the normal approval path.
      await createDefaultActionExecutor().execute('approval.request.decide', { artifactId, decision: 'approve' }, context);
      return ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(artifactId)!));
    };
    await TokenStorage.accountDirectoryAuthCredentials.set(credentialTarget, { token: createServedHomeAccountToken(directoryAccountId) });
    try {
      const first = await createRequest();
      expect(seen).toHaveLength(0);
      await expect(approve(first)).resolves.toMatchObject({
        status: 'executed', execution: { ok: true, result: { slug: pack.slug, version: pack.version } },
      });
      expect(seen).toHaveLength(2);
      expect(seen[0]).toMatchObject({ home: 'index', path: publisherCredentialPath, accountId: directoryAccountId });
      expect(seen[1]).toMatchObject({ home: 'index', path: publishPath, body: pack });
      expect(seen[1]!.headers.get('Authorization')).toBe('Bearer linked-publisher-credential');

      const replacement = await createRequest();
      await TokenStorage.accountDirectoryAuthCredentials.set(credentialTarget, { token: createServedHomeAccountToken(otherAccountId) });
      await expect(approve(replacement)).resolves.toMatchObject({ execution: { ok: false, errorCode: 'action_account_scope_changed' } });
      expect(seen).toHaveLength(2);
    } finally {
      await TokenStorage.accountDirectoryAuthCredentials.remove(credentialTarget);
    }
  });

  it('sends engagement through the linked Index and refuses an unlinked requester before acquiring a credential', async () => {
    const endpoint = 'https://store-index.example.test';
    const serverIdentityId = 'srv_store_index';
    const directoryAccountId = 'store-reader';
    const target = { endpoint, serverIdentityId };
    const linkPath = buildAccountDirectoryLinkHttpPathV1(serverIdentityId);
    const credentialPath = '/v1/account-directory/community-index/publisher-credential';
    const root = '/v1/community-index';
    const item = `${root}/listings/${pack.slug}`;
    const likePath = `${item}/like`;
    const followPath = `${root}/creators/store-creator/follow`;
    let linked = false;
    let issued = 0;
    let liked = false;
    let following = false;
    served = await serveActionHomes({
      homes: [
        { key: 'index', serverUrl: endpoint, serverIdentityId, accountId: directoryAccountId, currentAccount: true },
        { key: 'home', serverUrl: 'https://reader-home.example.test', accountId, currentAccount: true },
      ],
      route: request => {
        if (request.path === linkPath) {
          expect(request).toMatchObject({ home: 'home', accountId });
          return linked ? Response.json({ v: 1, issuerSubjectId: directoryAccountId }) : new Response(null, { status: 404 });
        }
        if (request.path === credentialPath) {
          expect(request).toMatchObject({ home: 'index', accountId: directoryAccountId });
          issued += 1;
          return Response.json({ token: 'linked-publisher-credential' });
        }
        if (!request.path.startsWith(root)) return undefined;
        expect(request.home).toBe('index');
        expect(request.headers.get('Authorization') === 'Bearer linked-publisher-credential').toBe(true);
        if (request.path === likePath) {
          expect(request.body).toEqual({ liked: true });
          liked = true;
        }
        if (request.path === followPath) {
          expect(request.body).toEqual({ following: true });
          following = true;
        }
        if (request.path === `${item}/engagement`) return Response.json({ liked, following });
        if (request.path === `${root}/following`) return Response.json({ listings: [] });
        return Response.json({ recorded: true });
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const [destination] = resolveStorePublishDestinations({
      scope, homeCommunityIndexEnabled: false, cloudCommunityPublishEnabled: true,
      homeLabel: 'Home', accountServiceLabel: 'Community', accountServiceTarget: target,
    });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    await TokenStorage.accountDirectoryAuthCredentials.set(target, { token: createServedHomeAccountToken(directoryAccountId) });
    try {
      await expect(recordCommunityIndexUse(destination!, pack.slug)).resolves.toMatchObject({
        ok: false, code: 'action', failure: { errorCode: 'directory_identity_not_linked' },
      });
      expect(issued).toBe(0);
      linked = true;
      const routing = await readStorePublisherActionRouting(destination!);
      const context = { surface: 'ui', authority: 'present_user' } as const;
      const run = scopedHomeActionExecutor(scope).confirmed;
      await expect(run(COMMUNITY_INDEX_ACTION_IDS_V1.like, { slug: pack.slug, liked: true, ...routing }, context)).resolves.toMatchObject({ ok: true });
      await expect(run(COMMUNITY_INDEX_ACTION_IDS_V1.follow, { accountId: 'store-creator', following: true, ...routing }, context)).resolves.toMatchObject({ ok: true });
      await expect(recordCommunityIndexUse(destination!, pack.slug)).resolves.toEqual({ ok: true, value: { recorded: true } });
      await expect(readFollowedCommunityListings(destination!)).resolves.toEqual({ ok: true, value: { listings: [] } });
      // A sheet that was opened for one publisher never goes on as the one who signed in meanwhile.
      const openedFor = (publisherSubject: string) => resolveStorePublishDestinations({
        scope, homeCommunityIndexEnabled: false, cloudCommunityPublishEnabled: true,
        homeLabel: 'Home', accountServiceLabel: 'Community', accountServiceTarget: { ...target, publisherSubject },
      })[0]!;
      await expect(recordCommunityIndexUse(openedFor(directoryAccountId), pack.slug)).resolves.toMatchObject({ ok: true });
      const issuedBefore = issued;
      await expect(recordCommunityIndexUse(openedFor('previous-publisher'), pack.slug)).resolves.toMatchObject({
        ok: false, code: 'action', failure: { errorCode: 'action_account_scope_changed' },
      });
      expect(issued).toBe(issuedBefore);
      await expect(scopedHomeActionExecutor(scope).confirmed(
        COMMUNITY_INDEX_ACTION_IDS_V1.engagementRead, { slug: pack.slug, ...routing }, context,
      )).resolves.toMatchObject({ ok: true, result: { liked: true, following: true } });
    } finally {
      await TokenStorage.accountDirectoryAuthCredentials.remove(target);
    }
  });

  it.each([503, 200])('keeps Home Following listings with a linked Index response of %i', async (status) => {
    const target = { endpoint: 'https://following-index.example.test', serverIdentityId: 'srv_following_index' };
    const directoryAccountId = 'following-reader';
    const homeUrl = 'https://following-home.example.test';
    const followed = { sourceId: 'community', itemId: pack.slug, kind: pack.kind, version: pack.version, title: pack.title };
    const linkPath = buildAccountDirectoryLinkHttpPathV1(target.serverIdentityId);
    const features = (await import('@/dev/testkit/fixtures/featureFixtures')).createRootLayoutFeaturesResponse();
    const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
    expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
    const { createPromptLibraryCatalogBoundary } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
    const { HAPPIER_COMMUNITY_SOURCE_ID } = await import('@happier-dev/protocol/registries');
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: {
      v: 2, disabledSourceIds: [HAPPIER_COMMUNITY_SOURCE_ID], sources: [],
    } }] });
    served = await serveActionHomes({
      homes: [
        { key: 'index', serverUrl: target.endpoint, serverIdentityId: target.serverIdentityId, accountId: directoryAccountId, currentAccount: true },
        { key: 'home', serverUrl: homeUrl, accountId, currentAccount: true },
      ],
      route: async request => {
        if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features);
        if (request.path === linkPath) return Response.json({ v: 1, issuerSubjectId: directoryAccountId });
        if (request.path === '/v1/account-directory/community-index/publisher-credential') {
          return Response.json({ token: 'linked-publisher-credential' });
        }
        if (request.path === '/v1/community-index/following') {
          if (request.home === 'home') return Response.json({ listings: [followed] });
          return status === 200 ? Response.json({ listings: [{ ...followed, itemId: 'unmapped-item' }] })
            : new Response(null, { status });
        }
        return await catalog.handle(request.path, { method: request.method }) ?? undefined;
      },
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { readCommunityFollowingListings } = await import('./apiCommunityIndexFollowing');
    const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace/marketplaceSourceRegistryV1');
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready', features } });
    await TokenStorage.accountDirectoryAuthCredentials.set(target, { token: createServedHomeAccountToken(directoryAccountId) });
    try {
      const destinations = resolveStorePublishDestinations({
        scope, homeCommunityIndexEnabled: true, cloudCommunityPublishEnabled: true,
        homeLabel: 'Home', accountServiceLabel: 'Community', accountServiceTarget: target,
      });
      await expect(readCommunityFollowingListings(destinations)).resolves.toEqual({
        ok: true, incomplete: true,
        listings: [{ ...followed, sourceId: deriveMarketplaceSourceId(homeUrl + '/v1/community-index/catalog.json') }],
      });
    } finally {
      await TokenStorage.accountDirectoryAuthCredentials.remove(target);
      resetServerFeaturesClientForTests();
    }
  });

  it('respects disabled Store publishing before sending public content', async () => {
    const seen: ServedHomeRequest[] = [];
    const actionsSettingsV1 = ActionsSettingsV1Schema.parse({
      v: 1, actions: { [COMMUNITY_INDEX_ACTION_IDS_V1.publish]: { enabled: false } },
    });
    const scope = await serve((request) => {
      if (request.path !== '/v1/community-index/listings') return undefined;
      seen.push(request);
      return Response.json({ slug: 'line-icons', version: '3' }, { status: 201 });
    }, { actionsSettingsV1 });
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const storage = getStorage();
    await storage.getState().activateSettingsScope(scope);
    storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1 } }));

    try {
      await expect(publishCommunityListingToDestination(homeDestination(scope), pack)).resolves.toMatchObject({ ok: false, code: 'action' });
      expect(seen).toEqual([]);
    } finally {
      storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1 }) } }));
    }
  });

  it('publishes the confirmed listing as the signed-in Account and returns its address', async () => {
    const seen: ServedHomeRequest[] = [];
    const scope = await serve((request) => {
      if (request.path !== '/v1/community-index/listings') return undefined;
      seen.push(request);
      return Response.json(
        { slug: 'line-icons', version: '3' },
        { status: 201 },
      );
    });

    await expect(publishCommunityListingToDestination(homeDestination(scope), pack)).resolves.toEqual({
      ok: true,
      value: { slug: 'line-icons', version: '3' },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', accountId, body: pack });
  });

  it('passes each typed refusal through unchanged', async () => {
    const answers = [
      Response.json({ error: 'slug_taken' }, { status: 409 }),
      Response.json({ error: 'byline_changed' }, { status: 409 }),
      Response.json(
        {
          error: 'quota_exceeded',
          budget: 'account',
          limitBytes: 500,
          usedBytes: 480,
        },
        { status: 413 },
      ),
      Response.json({ status: 'not_found' }, { status: 404 }),
    ];
    const scope = await serve((request) =>
      request.path === '/v1/community-index/listings'
        ? answers.shift()
        : undefined,
    );

    await expect(publishCommunityListingToDestination(homeDestination(scope), pack)).resolves.toEqual({
      ok: false,
      code: 'slug_taken',
    });
    await expect(publishCommunityListingToDestination(homeDestination(scope), pack)).resolves.toEqual({
      ok: false,
      code: 'byline_changed',
    });
    await expect(publishCommunityListingToDestination(homeDestination(scope), pack)).resolves.toEqual({
      ok: false,
      code: 'quota_exceeded',
      quota: {
        error: 'quota_exceeded',
        budget: 'account',
        limitBytes: 500,
        usedBytes: 480,
      },
    });
    await expect(publishCommunityListingToDestination(homeDestination(scope), pack)).resolves.toEqual({
      ok: false,
      code: 'not_found',
    });
  });

  it('preserves the publisher appeal refusal from the Home Action', async () => {
    const scope = await serve(request => request.path.endsWith('/appeal')
      ? Response.json({ error: 'community_index_not_found' }, { status: 404 }) : undefined);
    await expect(appealCommunityListing(homeDestination(scope), 'line-icons', 'Appeal details')).resolves.toEqual({
      ok: false, code: 'community_index_not_found',
    });
  });

  it('shows the linked publisher inventory and preview only for the matching Home requester', async () => {
    const { buildAccountDirectoryLinkHttpPathV1 } = await import('@happier-dev/protocol/auth/accountDirectory');
    const { createServedHomeAccountToken } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const endpoint = 'https://publisher-index.example.test';
    const serverIdentityId = 'srv_publisher_index';
    const directoryAccountId = 'directory-publisher';
    const foreign = 'foreign-home-account';
    const linkPath = buildAccountDirectoryLinkHttpPathV1(serverIdentityId);
    const credentialTarget = { endpoint, serverIdentityId };
    const indexReads: string[] = [];
    const preview = { listing: { title: listing.title, summary: listing.summary, license: listing.license, publisherByline: listing.publisherByline } };
    served = await serveActionHomes({
      homes: [
        { key: 'index', serverUrl: endpoint, serverIdentityId, accountId: directoryAccountId, currentAccount: true },
        { key: 'owner', serverUrl: 'https://publisher-home.example.test', accountId, currentAccount: true },
        { key: 'foreign', serverUrl: 'https://other-publisher-home.example.test', accountId: foreign, currentAccount: true },
      ],
      route: request => {
        if (request.path === linkPath) {
          return Response.json({ v: 1, issuerSubjectId: request.accountId === accountId ? directoryAccountId : 'other-directory-publisher' });
        }
        if (request.home !== 'index') return undefined;
        if (request.path === '/v1/account-directory/community-index/publisher-credential') {
          return Response.json({ token: 'linked-publisher-credential' });
        }
        if (request.path !== '/v1/community-index/mine' && request.path !== '/v1/community-index/publisher-preview') return undefined;
        expect(request).toMatchObject({ method: 'GET' });
        expect(request.headers.get('Authorization')).toBe('Bearer linked-publisher-credential');
        expect(request.url.searchParams.get('slug')).toBe(listing.slug);
        indexReads.push(request.path);
        return Response.json(request.path.endsWith('/mine') ? { listings: [listing] } : preview);
      },
    });
    const destinationFor = (key: 'owner' | 'foreign', requester: string) => {
      const [destination] = resolveStorePublishDestinations({
        scope: { serverId: served!.homes[key]!.id, accountId: requester },
        homeCommunityIndexEnabled: false, cloudCommunityPublishEnabled: true,
        homeLabel: 'Home', accountServiceLabel: 'Community', accountServiceTarget: credentialTarget,
      });
      return destination!;
    };
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    await TokenStorage.accountDirectoryAuthCredentials.set(credentialTarget, { token: createServedHomeAccountToken(directoryAccountId) });
    try {
      const owner = destinationFor('owner', accountId);
      const other = destinationFor('foreign', foreign);
      const { signal } = new AbortController();
      await expect(readMyCommunityListings(owner, { slug: listing.slug })).resolves.toEqual({ ok: true, value: { listings: [listing] } });
      await expect(readCommunityIndexPublisherPreview(owner, listing.slug, signal)).resolves.toEqual({ ok: true, value: preview });
      await expect(readMyCommunityListings(other, { slug: listing.slug })).resolves.toMatchObject({
        ok: false, code: 'action', failure: { errorCode: 'directory_identity_not_linked' },
      });
      await expect(readCommunityIndexPublisherPreview(other, listing.slug, signal)).resolves.toMatchObject({
        ok: false, code: 'action', failure: { errorCode: 'directory_identity_not_linked' },
      });
      expect(indexReads).toEqual(['/v1/community-index/mine', '/v1/community-index/publisher-preview']);
    } finally {
      await TokenStorage.accountDirectoryAuthCredentials.remove(credentialTarget);
    }
  });

  it('reads My listings and manages one listing through its own routes', async () => {
    const seen: ServedHomeRequest[] = [];
    const scope = await serve((request) => {
      if (!request.path.startsWith('/v1/community-index/')) return undefined;
      seen.push(request);
      if (request.path === '/v1/community-index/mine')
        return Response.json({ listings: [listing] });
      if (request.path.endsWith('/appeal'))
        return Response.json({ id: 'report-9' }, { status: 201 });
      if (request.path.endsWith('/reports'))
        return Response.json({ id: 'report-10' }, { status: 201 });
      return Response.json({ slug: 'line-icons' });
    });

    await expect(readMyCommunityListings(homeDestination(scope))).resolves.toEqual({
      ok: true,
      value: { listings: [listing] },
    });
    await expect(
      updateCommunityListingMetadata(homeDestination(scope), 'line-icons', {
        summary: 'New words.',
      }),
    ).resolves.toEqual({ ok: true, value: { slug: 'line-icons' } });
    await expect(
      withdrawCommunityListing(homeDestination(scope), 'line-icons'),
    ).resolves.toEqual({ ok: true, value: { slug: 'line-icons' } });
    await expect(
      appealCommunityListing(homeDestination(scope), 'line-icons', 'The mark is my own.'),
    ).resolves.toEqual({ ok: true, value: { id: 'report-9' } });
    await expect(
      reportCommunityListing({ kind: 'governed', scope }, 'line-icons', {
        kind: 'malware',
        details: 'Bundles a script.',
      }),
    ).resolves.toEqual({ ok: true, value: { id: 'report-10' } });

    expect(
      seen.map((request) => [request.method, request.path, request.body]),
    ).toEqual([
      ['GET', '/v1/community-index/mine', undefined],
      [
        'PATCH',
        '/v1/community-index/listings/line-icons',
        { summary: 'New words.' },
      ],
      ['DELETE', '/v1/community-index/listings/line-icons/withdraw', {}],
      [
        'POST',
        '/v1/community-index/listings/line-icons/appeal',
        { details: 'The mark is my own.' },
      ],
      [
        'POST',
        '/v1/community-index/listings/line-icons/reports',
        { kind: 'malware', details: 'Bundles a script.' },
      ],
    ]);
  });
});


it('keeps native publication available while a connected Directory cannot enable disabled Cloud publishing', () => {
  const input = {
    scope: { serverId: 'home', accountId },
    homeCommunityIndexEnabled: true,
    homeLabel: 'Home',
    accountServiceLabel: 'Cloud',
    accountServiceTarget: { endpoint: 'https://cloud.example.test', serverIdentityId: 'cloud' },
  };
  const enabled = { ...input, cloudCommunityPublishEnabled: true };
  expect(resolveStorePublishDestinations(enabled).map(row => row.kind)).toEqual(['home', 'account_service']);
  const disabled = { ...input, cloudCommunityPublishEnabled: false };
  expect(resolveStorePublishDestinations(disabled).map(row => row.kind)).toEqual(['home']);
});
