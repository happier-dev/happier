import { createHash } from 'node:crypto';
import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountDirectoryLinkReadResponseV1Schema, buildAccountDirectoryLinkHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import {
  serveActionHomes,
  type ServedHomeRequest,
} from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
  primeServerFeaturesSnapshot,
  resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { getStorage } from '@/sync/domains/state/storage';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { setAccountServiceEndpoint } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { chooseGalleryImageAction, galleryCoverState, galleryImageAction, galleryOrder } from '../publish/storeGallery.testSupport';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
const pickGalleryImages = vi.hoisted(() => vi.fn());
vi.mock('@/utils/files/nativePickImages', () => ({ nativePickImages: pickGalleryImages }));
const modal = vi.hoisted(() => ({ confirm: true }));
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({
    renderCustomModals: true,
    spies: { confirm: async () => modal.confirm },
  }).module;
});

const { Modal, ModalProvider } = await import('@/modal');
const { StoreMyListingsScreen } = await import('./StoreMyListingsScreen');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { buildPluginsHomeRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
// Warm the lazy action executor once before timed UI assertions.
await import('@/sync/ops/actions/defaultActionExecutor');

const accountId = 'account-publisher';
const PUBLISHER_HOME = 'https://home.example.test';
const listing = (overrides: Record<string, unknown>) => ({
  id: 'l1',
  slug: 'warm-paper',
  kind: 'designSystem',
  status: 'live',
  restrictionReason: null,
  title: 'Warm Paper',
  summary: 'A calm, editorial system.',
  markdownDescription: '# Warm Paper',
  galleryKeys: [],
  tags: ['editorial', 'paper'],
  cover: null,
  category: null,
  license: 'CC BY 4.0',
  publisherByline: 'Ana Ruiz',
  versions: [
    { version: '5', changelog: 'Pricing block.' as string | null, createdAt: 1_700_000_000_000 },
    {
      version: '6',
      changelog: 'Warmer dark paper.',
      createdAt: 1_710_000_000_000,
    },
  ],
  reportCount: 0,
  ...overrides,
});
const LISTINGS = [
  listing({}),
  listing({
    id: 'l2',
    slug: 'pricing-page-kit',
    kind: 'asset',
    title: 'Pricing page kit',
    status: 'restricted',
    restrictionReason: 'A copyright notice from Northwind Studio.',
    reportCount: 1,
    versions: [{ version: '4', changelog: null, createdAt: 1_700_000_000_000 }],
  }),
  listing({
    id: 'l3',
    slug: 'desk-scenes',
    kind: 'asset',
    title: 'Desk scenes',
    status: 'withdrawn',
  }),
];

let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;
async function disposeServedHome() {
  const home = served;
  served = null;
  await home?.dispose();
}

afterEach(async () => {
  await disposeServedHome();
  modal.confirm = true;
  pickGalleryImages.mockReset();
  resetServerFeaturesClientForTests();
  vi.restoreAllMocks();
  await standardCleanup();
});

async function open(
  slug: string | null,
  remote = false,
  host: (page: React.ReactElement) => React.ReactElement = (page) => page,
  listings = LISTINGS,
  index?: (request: ServedHomeRequest) => Promise<Response>,
  accountCatalog?: (path: string, init?: RequestInit) => Promise<Response | null> | null,
  community?: 'closed' | 'outage' | (() => boolean),
  homeAlsoOffersIndex = false,
  restored?: {
    target?: 'home' | 'service';
    linkedPublisher?: () => string;
    homeFeatureStatus?: () => 'error' | 'on' | 'off';
    signedOut?: boolean;
    refuseCommunityFeatures?: () => Promise<boolean>;
  },
) {
  const writes: ServedHomeRequest[] = [];
  let reads = 0;
  let screenOpening = false;
  const features = createRootLayoutFeaturesResponse();
  if (!tryWriteServerEnabledBitInPlace(features, 'communityIndex', !remote || homeAlsoOffersIndex)
    || !tryWriteServerEnabledBitInPlace(features, 'happierCloud.publishToCommunity', remote))
    throw new Error('Unable to enable the Community Index');
  // The Account Service lists community items; the Home without its own Index does not.
  const communityFeatures = createRootLayoutFeaturesResponse();
  if (!tryWriteServerEnabledBitInPlace(communityFeatures, 'communityIndex', community !== 'closed')) throw new Error('Unable to open the community');
  const endpoint = 'https://community.example.test';
  const serverIdentityId = 'srv_community_publisher';
  served = await serveActionHomes({
    homes: [
      { key: 'home', serverUrl: PUBLISHER_HOME, accountId, currentAccount: true },
      ...(remote ? [{ key: 'community', serverUrl: endpoint, serverIdentityId, accountId: 'publisher-at-service', currentAccount: true }] : []),
    ],
    route: async (request) => {
      const artifactRequest = request.path.startsWith('/v1/artifacts') || request.path.startsWith('/v2/artifacts');
      const automationQuery = request.path === '/v3/automations/query';
      if (request.home === 'home' && accountCatalog && (request.method === 'GET' || artifactRequest || automationQuery)) {
        const response = await accountCatalog(artifactRequest ? request.path + request.url.search : request.path, {
          method: request.method, headers: request.headers, signal: request.signal,
          body: request.body == null ? undefined : JSON.stringify(request.body),
        });
        if (response) return response;
      }
      if (request.home === 'community' && (community === 'outage' || typeof community === 'function' && community())) {
        return Response.json({ error: 'unavailable' }, { status: 503 });
      }
      if (request.path === '/v1/features') {
        if (request.home === 'community') {
          return screenOpening && await restored?.refuseCommunityFeatures?.()
            ? Response.json({ error: 'unavailable' }, { status: 503 })
            : Response.json(communityFeatures);
        }
        return restored?.homeFeatureStatus?.() === 'error'
          ? Response.json({ error: 'unavailable' }, { status: 503 })
          : Response.json(features);
      }
      if (request.home === 'community' && request.path === '/v1/account-directory/community-index/publisher-credential') {
        return Response.json({ token: 'community-publisher-credential' });
      }
      // Signing in to the Account Service linked this Home to that identity; every change reads the link back.
      if (remote && request.home === 'home' && request.path === buildAccountDirectoryLinkHttpPathV1(serverIdentityId)) {
        return Response.json(AccountDirectoryLinkReadResponseV1Schema.parse({ v: 1, issuerSubjectId: restored?.linkedPublisher?.() ?? 'publisher-at-service' }));
      }
      if (!request.path.startsWith('/v1/community-index/')) return undefined;
      if (remote && !(homeAlsoOffersIndex && request.home === 'home')
        && (request.home !== 'community' || request.headers.get('authorization') !== 'Bearer community-publisher-credential')) {
        return Response.json({ error: 'not_found' }, { status: 404 });
      }
      if (index) {
        if (request.method === 'GET') reads += 1;
        else writes.push(request);
        return index(request);
      }
      if (request.path === '/v1/community-index/mine') {
        reads += 1;
        return Response.json({ listings });
      }
      if (request.method !== 'GET') writes.push(request);
      if (listings !== LISTINGS && request.method === 'PATCH' && request.path === '/v1/community-index/listings/warm-paper') {
        const index = listings.findIndex(row => row.slug === 'warm-paper');
        if (index >= 0 && request.body && typeof request.body === 'object') {
          const { expectedGalleryKeys: _base, ...metadata } = request.body as Record<string, unknown>;
          listings[index] = { ...listings[index]!, ...metadata };
        }
      }
      if (request.path.endsWith('/appeal'))
        return Response.json({ id: 'a1' }, { status: 201 });
      const slugOf = request.path.split('/')[4];
      return Response.json({ slug: slugOf });
    },
  });
  if (remote) {
    await setAccountServiceEndpoint({ url: endpoint, serverIdentityId, source: 'user' });
    const token = `header.${btoa(JSON.stringify({ sub: 'publisher-at-service' }))}.sig`;
    if (restored?.signedOut) await TokenStorage.accountDirectoryAuthCredentials.remove({ endpoint, serverIdentityId });
    else await TokenStorage.accountDirectoryAuthCredentials.set({ endpoint, serverIdentityId }, { token });
  }
  if (restored?.refuseCommunityFeatures) {
    // Let the mounted screen probe the Community endpoint again after harness setup.
    resetServerFeaturesClientForTests();
  }
  const serverId = served.homes.home!.id;
  primeServerFeaturesSnapshot({
    serverId,
    snapshot: restored?.homeFeatureStatus?.() === 'error' ? { status: 'error', reason: 'response_status', httpStatus: 503 }
      : { status: 'ready', features },
  });
  if (restored?.homeFeatureStatus?.() === 'off') tryWriteServerEnabledBitInPlace(features, 'communityIndex', false);
  const scope = { serverId, accountId };
  const destinationId = restored?.target === 'home' ? `home:${serverId}`
    : restored?.target === 'service' ? `account-service:${serverIdentityId}` : undefined;
  getStorage().setState({ profileScope: scope, settingsScope: scope });
  screenOpening = true;
  const screen = await renderScreen(
    <>
      {host(<StoreMyListingsScreen slug={slug} destinationId={destinationId} />)}
      <ModalProvider />
    </>,
  );
  return { screen, writes, reads: () => reads };
}

it('shows the Account Service outage in Following and recovers when the person retries', async () => {
  const { StoreFollowingSection } = await import('./StoreFollowingSection');
  let unavailable = true;
  const { screen } = await open(null, true, () => <StoreFollowingSection />, LISTINGS, async request => {
    expect(request.path).toBe('/v1/community-index/following');
    return Response.json({ listings: [] });
  }, undefined, () => unavailable);
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('Couldn’t reach Happier Community'), { timeout: 5000 });
  expect(screen.findByTestId('store.following.empty')).toBeNull();

  unavailable = false;
  await screen.pressByTestIdAsync('store.following.error.retry');
  await vi.waitFor(() => expect(screen.findByTestId('store.following.empty')).not.toBeNull(), { timeout: 5000 });
  expect(screen.findByTestId('store.following.error')).toBeNull();
});

describe('Store → My listings', () => {
  it.each([false, true])('keeps unsaved Home listing edits when the pending Community probe settles (refused: %s)', async refused => {
    let probeStarted = false;
    const answer = createDeferred<boolean>();
    const { screen, writes } = await open('warm-paper', true, undefined, LISTINGS, undefined, undefined, undefined, true, {
      target: 'home',
      refuseCommunityFeatures: () => {
        probeStarted = true;
        return answer.promise;
      },
    });
    try {
      await vi.waitFor(() => expect(probeStarted).toBe(true));
      const field = 'store.mine.details.summary';
      const draft = 'Cream paper with a coral accent.';
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.edit.summary')).not.toBeNull());
      await screen.pressByTestIdAsync('store.mine.details.edit.summary');
      await act(async () => screen.changeTextByTestId(field, draft));
      expect(screen.findByTestId(field)?.props.value).toBe(draft);

      await act(async () => answer.resolve(refused));
      await flushHookEffects();

      expect(screen.findByTestId(field)?.props.value).toBe(draft);
      expect(writes).toEqual([]);
    } finally {
      answer.resolve(refused);
      await screen.unmount();
    }
  });

  it('retries an unanswered Home on its saved listing route', async () => {
    let answers = false;
    const { screen } = await open('warm-paper', false, undefined, LISTINGS, undefined, undefined, undefined, false,
      { target: 'home', homeFeatureStatus: () => answers ? 'on' : 'error' });
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.destination.recover')).not.toBeNull());
      expect(screen.getTextContent()).not.toContain(t('capabilities.store.community.publish.errors.not_found'));
      answers = true;
      await screen.pressByTestIdAsync('store.publish.destination.recover');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Warm Paper'));
    } finally {
      await screen.unmount();
    }
  });

  it('can retry an unanswered Home from the My listings shelf', async () => {
    let answers = false;
    const { screen } = await open(null, false, undefined, LISTINGS, undefined, undefined, undefined, false,
      { homeFeatureStatus: () => answers ? 'on' : 'error' });
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.destination.recover')).not.toBeNull());
      expect(screen.getTextContent()).not.toContain(t('capabilities.store.community.publish.errors.not_found'));
      answers = true;
      await screen.pressByTestIdAsync('store.publish.destination.recover');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Warm Paper'));
    } finally {
      await screen.unmount();
    }
  });

  it('shows that the Home confirmed publishing is off on its saved listing route', async () => {
    const { screen, reads } = await open('warm-paper', false, undefined, LISTINGS, undefined, undefined, undefined, false,
      { target: 'home', homeFeatureStatus: () => 'off' });
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('capabilities.store.community.publish.errors.not_found')));
      expect(reads()).toBe(0);
    } finally {
      await screen.unmount();
    }
  });

  it('offers sign-in on a saved Community listing route even when the Home offers its own Index', async () => {
    const { screen, reads } = await open('warm-paper', true, undefined, LISTINGS, undefined, undefined, undefined, true,
      { target: 'service', signedOut: true });
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.destination.recover')).not.toBeNull());
      expect(screen.getTextContent()).toContain(t('capabilities.store.community.publish.signInToPublish', {
        name: t('capabilities.store.community.publish.destinationAccountService'),
      }));
      expect(reads()).toBe(0);
    } finally {
      await screen.unmount();
    }
  });
  it.each([
    ['closed', 'Publishing to Happier Community isn’t open yet.'],
    ['outage', 'Couldn’t reach Happier Community'],
  ] as const)('says why the community lists nothing here: %s', async (community, reason) => {
    const { screen } = await open(null, true, undefined, LISTINGS, undefined, undefined, community);
    await vi.waitFor(() => expect(screen.findByTestId('store.mine.unavailable')).toBeTruthy(), { timeout: 5000 });
    expect(screen.getTextContent()).toContain(reason);
  });

  it.each([null, 'warm-paper'])('drops the previous publisher’s private listings after a credential replacement (%s)', async slug => {
    const publisher = { endpoint: 'https://community.example.test', serverIdentityId: 'srv_community_publisher' };
    const installToken = (sub: string, signature: string) => TokenStorage.accountDirectoryAuthCredentials.set(publisher,
      { token: `header.${btoa(JSON.stringify({ sub }))}.${signature}` });
    const received = createDeferred<void>();
    const respond = createDeferred<void>();
    let nextPublisher = false;
    const { screen, reads } = await open(slug, true, undefined, LISTINGS, async request => {
      if (request.path !== '/v1/community-index/mine') return Response.json({ error: 'not_found' }, { status: 404 });
      if (!nextPublisher) return Response.json({ listings: [LISTINGS[0]] });
      received.resolve();
      await respond.promise;
      return Response.json({ listings: [{ ...LISTINGS[0], title: 'Private to the second publisher' }] });
    }, undefined, undefined, false, {
      ...(slug ? { target: 'service' } : {}),
      linkedPublisher: () => nextPublisher ? 'other-publisher-at-service' : 'publisher-at-service',
    });
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Warm Paper'));
      const firstReads = reads();
      await act(async () => { await installToken('publisher-at-service', 'renewed'); });
      await flushHookEffects();
      expect(reads()).toBe(firstReads);
      expect(screen.getTextContent()).toContain('Warm Paper');

      nextPublisher = true;
      await act(async () => { await installToken('other-publisher-at-service', 'sig'); });
      await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('Warm Paper'));
      await vi.waitFor(() => expect(reads()).toBe(firstReads + 1));
      await received.promise;
      await act(async () => respond.resolve());
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Private to the second publisher'));
    } finally {
      respond.resolve();
      await screen.unmount();
    }
  });

  it('shows that the listing is unavailable after a successful empty read', async () => {
    const { screen } = await open('warm-paper', false, undefined, []);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.detail.missing')).not.toBeNull());
      expect(screen.getTextContent()).toContain(t('capabilities.store.community.publish.errors.listing_unavailable'));
    } finally {
      await screen.unmount();
    }
  });

  it('shows the website outage when the Home returns an empty My listings shelf', async () => {
    const { screen, reads } = await open(null, true, undefined, [], undefined, undefined, 'outage', true);
    await vi.waitFor(() => {
      expect(reads()).toBeGreaterThan(0);
      expect(screen.getTextContent()).toContain('Couldn’t reach Happier Community');
    }, { timeout: 5000 });
    expect(screen.findByTestId('store.mine.empty')).toBeNull();
  });

  it('offers Retry when one destination fails and the other lists nothing', async () => {
    let unavailable = true;
    const { screen } = await open(null, true, undefined, [], async request => {
      if (request.home === 'community' && unavailable) return new Response(null, { status: 503 });
      return Response.json({ listings: [] });
    }, undefined, undefined, true);
    await vi.waitFor(() => expect(screen.findByTestId('store.mine.failed') ?? screen.findByTestId('store.mine.refreshFailed')).not.toBeNull(), { timeout: 5000 });
    expect(screen.findByTestId('store.mine.empty')).toBeNull();

    unavailable = false;
    await screen.pressByTestIdAsync('store.mine.retry');
    await vi.waitFor(() => expect(screen.findByTestId('store.mine.empty')).not.toBeNull(), { timeout: 5000 });
    expect(screen.findByTestId('store.mine.failed')).toBeNull();
  });

  it.each(['designTemplate', 'designSystem'] as const)('shows repository guidance only when a %s can come from a checkout', async kind => {
    const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { storePublishArtifactKindsForRegistryKindV1 } = await import('@happier-dev/protocol/artifacts/artifactSharingV1');
    const { isArtifactInventoryLoaded } = await import('@/sync/domains/artifacts/artifactInventory');
    const { DESIGN_WORK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const { screen } = await open('warm-paper', false, undefined, [listing({ kind })], undefined, boundary.handle);
    try {
      await vi.waitFor(() => {
        expect(screen.findByTestId('store.mine.detail.header')).not.toBeNull();
        expect(isArtifactInventoryLoaded(getStorage().getState(), storePublishArtifactKindsForRegistryKindV1(kind))).toBe(true);
      });
      await act(async () => getStorage().setState({ artifactsLoaded: true }));
      expect(Boolean(screen.findByTestId('store.mine.publishFromRepository'))).toBe(kind === 'designTemplate');
      expect(screen.findByTestId('store.mine.publishVersion')).toBeNull();
      // A locked Work may be the published source, so nothing is claimed about a repository.
      await act(async () => getStorage().setState({ artifactsLoaded: false, artifactBrowserLoaded: false, artifactInventoryKindsLoaded: [],
        artifactInventoryKindsPartial: [...storePublishArtifactKindsForRegistryKindV1(kind), DESIGN_WORK_ARTIFACT_KIND_V1] }));
      expect(screen.findByTestId('store.mine.publishFromRepository')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });
  it('lets the publisher retry a failed cold Workflow source read', async () => {
    const { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1: kind } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const { createArtifactStoreBoundary, createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { isArtifactInventoryLoaded } = await import('@/sync/domains/artifacts/artifactInventory');
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const published = listing({ kind: 'workflow' });
    let unavailable = true;
    let refused = false;
    const { screen } = await open('warm-paper', false, undefined, [published], undefined, async (path, init) => {
      const url = new URL(path, PUBLISHER_HOME);
      if (unavailable && url.pathname === '/v1/artifacts' && init?.method === 'GET'
        && url.searchParams.get('kinds') === JSON.stringify([kind])) {
        refused = true;
        return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
      }
      if (url.pathname === '/v3/automations/query' && init?.method === 'POST') {
        return Response.json({ automations: [], nextCursor: null });
      }
      return boundary.handle(path, init);
    });
    try {
      const id = '60d8d2b5-75a7-45ea-9fd8-421ddcbeb2ca';
      const revision = { headerVersion: 1, bodyVersion: 7 };
      boundary.replaceStoredRow(createPlainArtifactHttpFixture({
        id, title: published.title, access: 'owner', ownerAccountId: accountId, isDecrypted: true,
        rawHeader: { kind, definitionId: id, revision, metadata: { title: published.title,
          publishedAs: { listingId: published.slug, indexUrl: served!.homes.home!.id } } },
        body: JSON.stringify({ kind, definition: { version: 1, inputs: [], defaults: {}, blocks: [
          { kind: 'wait', id: 'check', document: { text: 'Check the release', references: [], attachments: [] } },
        ] } }),
        ...revision, seq: 1, createdAt: 1, updatedAt: 2,
      }, accountId));
      await vi.waitFor(() => {
        expect(screen.findByTestId('store.mine.detail.header')).not.toBeNull();
        expect(refused).toBe(true);
      }, { timeout: 5000 });
      expect(screen.findByTestId('store.mine.publishVersion')).toBeNull();
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.source.retry')).not.toBeNull());

      unavailable = false;
      await screen.pressByTestIdAsync('store.mine.source.retry');
      await vi.waitFor(() => {
        expect(isArtifactInventoryLoaded(getStorage().getState(), [kind])).toBe(true);
        expect(screen.findByTestId('store.mine.publishVersion')).not.toBeNull();
      }, { timeout: 5000 });
      expect(screen.findByTestId('store.mine.source.retry')).toBeNull();
      await screen.pressByTestIdAsync('store.mine.publishVersion');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')).not.toBeNull(), { timeout: 5000 });
    } finally {
      await screen.unmount();
    }
  });
  it.each(['designTemplate', 'designSystem'] as const)('opens the existing publish sheet from the owned %s source in My listings', async listingKind => {
    const { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } =
      await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const { createArtifactStoreBoundary, createPlainArtifactHttpFixture, seedAdmittedArtifactRows } =
      await import('@/dev/testkit/harness/artifactStoreBoundary');
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const kind = listingKind === 'designTemplate' ? DESIGN_WORK_ARTIFACT_KIND_V1 : DESIGN_SYSTEM_ARTIFACT_KIND_V1;
    let publishedListing = listing({ kind: listingKind });
    const { screen, writes } = await open('warm-paper', false, undefined, [publishedListing], async request => {
      if (request.path.endsWith('/mine')) return Response.json({ listings: [publishedListing] });
      if (request.path.endsWith('/publisher-preview') && request.url.searchParams.get('slug') === 'warm-paper') {
        const { title, summary, license, publisherByline, status } = publishedListing;
        return Response.json({ listing: { title, summary, license, publisherByline, status, expectedWorkflowVersion: '6' } });
      }
      if (request.path === '/v1/community-index/listings/warm-paper' && request.method === 'PATCH') {
        publishedListing = { ...publishedListing, ...(request.body as object) };
        return Response.json({ slug: publishedListing.slug });
      }
      if (request.path === '/v1/community-index/listings/warm-paper/versions' && request.method === 'POST') {
        publishedListing = { ...publishedListing, versions: [...publishedListing.versions, {
          version: '7', createdAt: 1_720_000_000_000, changelog: null,
        }] };
        return Response.json({ slug: publishedListing.slug, version: '7', status: 'live' }, { status: 201 });
      }
      return Response.json({}, { status: 404 });
    }, async (path, init) => path === '/v1/account/plugin-storage/happier.design'
      ? Response.json({ status: 'absent' }) : boundary.handle(path, init));
    let disposeDesign: (() => Promise<void>) | undefined;
    const { recordAccountStoredContentServerRequirements } = await import('@/sync/http/accountStoredContentCompatibility');
    try {
      if (listingKind === 'designTemplate') {
        const { PLUGIN_DATA_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } =
          await import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1');
        const protocolVersion = PLUGIN_DATA_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION.protocolVersion;
        recordAccountStoredContentServerRequirements({ serverUrl: PUBLISHER_HOME, requirements: {
          v: 1, minimumProtocolVersion: protocolVersion, currentProtocolVersion: protocolVersion,
          declarationTransport: 'http-header-and-socket-auth-v1',
        } });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the Work Home Account');
        const { manifest, activateAccount } = await import('@happier-dev/plugins-design/manifest');
        const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const design = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount, accountLifetime, publishProjection: true });
        disposeDesign = design.dispose;
      }
      const rawHeader = { kind, title: 'Warm Paper', publishedAs: { listingId: 'warm-paper', indexUrl: served!.homes.home!.id } };
      const source = {
        id: '60d8d2b5-75a7-45ea-9fd8-421ddcbeb2ca', title: 'Warm Paper', isDecrypted: true as const,
        access: 'owner' as const, ownerAccountId: accountId, rawHeader,
        body: JSON.stringify(kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? {
          v: 1, kind, roots: ['frame'], nodes: { frame: { kind: 'frame', title: 'Warm Paper', children: [] } },
          frames: { frame: { frameId: 'frame', frameRevision: 1, stylesheet: '', styles: {},
            layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'Autumn palette' } } } } },
          viewports: [], themeModes: [], assets: [],
        } : { v: 1, kind, designMarkdown: 'Use warm neutrals.', tokenModes: [], provenance: [], specimens: [], assets: [] }),
        headerVersion: 1, bodyVersion: 2, seq: 1, createdAt: 1, updatedAt: 2,
      };
      boundary.replaceStoredRow(createPlainArtifactHttpFixture(source, accountId));
      await act(async () => {
        getStorage().setState({ artifactsLoaded: true });
        seedAdmittedArtifactRows([source], getStorage());
      });
      await vi.waitFor(() => {
        expect(screen.findByTestId('store.mine.detail.header'), 'listing detail').not.toBeNull();
        expect(screen.findByTestId('store.mine.publishVersion'), 'published source in the Account').not.toBeNull();
      }, { timeout: 5000 });
      if (listingKind === 'designSystem') {
        const secondTab = await renderScreen(<StoreMyListingsScreen slug="warm-paper" />);
        try {
          await vi.waitFor(() => expect(secondTab.findByTestId('store.mine.details.edit.title')).not.toBeNull());
          await secondTab.pressByTestIdAsync('store.mine.details.edit.title');
          await act(async () => secondTab.changeTextByTestId('store.mine.details.title', 'Warm Paper from tab B'));
          await secondTab.pressByTestIdAsync('store.mine.details.save');
          await vi.waitFor(() => expect(secondTab.findByTestId('store.mine.details.saved')).not.toBeNull());
          expect(publishedListing.title).toBe('Warm Paper from tab B');
        } finally {
          await secondTab.unmount();
        }
      }
      const alert = vi.mocked(Modal.alert);
      alert.mockClear();
      await screen.pressByTestIdAsync('store.mine.publishVersion');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary') ?? alert.mock.lastCall).toBeTruthy(), { timeout: 5000 });
      expect(alert.mock.lastCall?.[1]).toBeUndefined();
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false), { timeout: 5000 });
      expect(screen.getTextContent()).toContain('Warm Paper');
      if (listingKind === 'designTemplate') {
        expect(writes).toEqual([]);
      } else {
        await screen.pressByTestIdAsync('store.publish.primary');
        await vi.waitFor(() => expect(screen.findByTestId('store.mine.version.7.current')).not.toBeNull());
        await act(async () => Modal.hideAll());
        await screen.pressByTestIdAsync('store.mine.details.edit.summary');
        await act(async () => screen.changeTextByTestId('store.mine.details.summary', 'Summary from tab A'));
        await screen.pressByTestIdAsync('store.mine.details.save');
        await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.saved')).not.toBeNull());

        const reopened = await renderScreen(<StoreMyListingsScreen slug="warm-paper" />);
        try {
          await vi.waitFor(() => expect(reopened.findByTestId('store.mine.version.7.current')).not.toBeNull());
          expect.soft(reopened.getTextContent()).toContain('Warm Paper from tab B');
          expect.soft(reopened.getTextContent()).toContain('Summary from tab A');
          expect(writes.at(-1)?.body).toEqual({ summary: 'Summary from tab A' });
        } finally {
          await reopened.unmount();
        }
      }
    } finally {
      await screen.unmount();
      await disposeDesign?.();
      if (listingKind === 'designTemplate') recordAccountStoredContentServerRequirements({ serverUrl: PUBLISHER_HOME, requirements: undefined });
    }
  });

  it('opens the exact live version through the Registry source saved for this custom Home', async () => {
    const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
    const { communityIndexCatalogUrlV1 } = await import('@happier-dev/protocol/registries');
    const { createPromptLibraryCatalogBoundary } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
    const { readStoreListingRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const catalogUrl = communityIndexCatalogUrlV1(PUBLISHER_HOME);
    const sourceId = deriveMarketplaceSourceId(catalogUrl);
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: {
      v: 2, disabledSourceIds: [],
      sources: [{ id: sourceId, title: 'This Home', url: catalogUrl, format: 'happier-catalog',
        kinds: ['designSystem'], enabled: true, addedAt: 1 }],
    } }] });
    const push = vi.fn();
    const { screen } = await open('warm-paper', false, page => (
      <DestinationInstanceHost tabId="my-listing" phone={false} ref={{ kind: 'store', params: {} }}
        pathname="/plugins" focused visible navigation={{ push, replace: vi.fn(), back: vi.fn(), canGoBack: () => false }}>
        {page}
      </DestinationInstanceHost>
    ), LISTINGS, undefined, catalog.handle);
    try {
      const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('store.mine.detail.header'), 'listing detail').not.toBeNull();
        expect(screen.findByTestId('store.mine.detail.openListing'), 'open the saved Registry listing').not.toBeNull();
      });
      await screen.pressByTestIdAsync('store.mine.detail.openListing');
      expect(readStoreListingRoute(push.mock.lastCall?.[0]?.params)).toEqual({ kind: 'store', reference: {
        type: 'registryItem', kind: 'designSystem', sourceId, itemId: 'warm-paper', version: '6',
      } });
    } finally {
      await screen.unmount();
    }
  });

  it('lists every listing with its status and reports, and names a restricted one once with its appeal', async () => {
    const { screen, reads } = await open(null);
    try {
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.mine.row.warm-paper')).not.toBeNull(),
      );
      const status = (slug: string) =>
        screen.getTextContent(
          screen.findByTestId(`store.mine.row.${slug}.status`)!,
        );
      expect(status('warm-paper')).toContain(
        t('capabilities.store.community.mine.status.live'),
      );
      expect(status('pricing-page-kit')).toContain(
        t('capabilities.store.community.mine.status.restricted'),
      );
      expect(status('desk-scenes')).toContain(
        t('capabilities.store.community.mine.status.withdrawn'),
      );
      expect(
        screen.findByTestId('store.mine.row.pricing-page-kit.reports'),
      ).not.toBeNull();
      expect(
        screen.findByTestId('store.mine.row.warm-paper.reports'),
      ).toBeNull();
      expect(
        screen.getTextContent(screen.findByTestId('store.mine.restricted')!),
      ).toContain('A copyright notice from Northwind Studio.');
      expect(reads()).toBe(1);
    } finally {
      await screen.unmount();
    }
  });

  it('withdraws from a row’s menu and leads Publish a listing to the person’s own things', async () => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 2, fontScale: 1 });
    const push = vi.fn();
    const { screen, writes } = await open(null, false, (page) => (
      <DestinationInstanceHost tabId="my-listings" phone={false} ref={{ kind: 'store', params: {} }} pathname="/plugins"
        focused visible navigation={{ push, replace: () => {}, back: () => {}, canGoBack: () => false }}>
        {page}
      </DestinationInstanceHost>
    ));
    const menuOf = (slug: string): readonly { id: string; onPress: () => void }[] =>
      screen.root.findAll((node) => node.props?.overflowTriggerTestID === `store.mine.row.${slug}.more`)[0]!.props.actions;
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.row.warm-paper')).not.toBeNull());
      expect(screen.getTextContent(screen.findByTestId('store.mine.heads')!)).toContain(
        t('capabilities.store.community.mine.columns.reports'));
      expect(menuOf('warm-paper').map(action => action.id)).toEqual(['details', 'withdraw']);
      expect(menuOf('pricing-page-kit').map(action => action.id)).toEqual(['appeal', 'details', 'withdraw']);
      expect(menuOf('desk-scenes').map(action => action.id)).toEqual(['details']);
      await act(async () => { menuOf('warm-paper').find(action => action.id === 'withdraw')!.onPress(); });
      await vi.waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]!.path).toContain('warm-paper');
      await vi.waitFor(() => expect(menuOf('warm-paper').map(action => action.id)).toEqual(['details']));
      await screen.pressByTestIdAsync('store.mine.publish');
      expect(push).toHaveBeenCalledWith('/artifacts');
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    { phone: true, history: true },
    { phone: true, history: false },
    { phone: false, history: false },
  ])('returns from a listing through history, else to My listings (phone=$phone, history=$history)', async ({ phone, history }) => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: phone ? 390 : 1440, height: 844, scale: 2, fontScale: 1 });
    const back = vi.fn();
    const replace = vi.fn();
    const { screen } = await open('warm-paper', false, (page) => (
      <DestinationInstanceHost tabId="my-listing" phone={phone} ref={{ kind: 'store', params: {} }} pathname="/plugins"
        focused visible navigation={{ push: () => {}, replace, back, canGoBack: () => history }}>
        {page}
      </DestinationInstanceHost>
    ));
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.detail.header')).not.toBeNull());
      const backs = screen.root.findAll((node) => node.props?.accessibilityLabel === t('common.back')
        && typeof node.props.onPress === 'function');
      if (!phone) {
        // A wide layout's way out is the Store's own chrome, so the page draws none.
        expect(backs).toHaveLength(0);
        return;
      }
      expect(backs.length).toBeGreaterThan(0);
      await act(async () => { backs[0]!.props.onPress(); });
      expect(back).toHaveBeenCalledTimes(history ? 1 : 0);
      if (!history) expect(replace).toHaveBeenCalledWith(buildPluginsHomeRoute('app', { view: 'mine' }));
    } finally {
      await screen.unmount();
    }
  });

  it.each([false, true])('saves only changed details, without a new version (Account Service: %s)', async (remote) => {
    const { screen, writes } = await open('warm-paper', remote);
    try {
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.mine.details.save')).not.toBeNull(),
      );
      expect(screen.getTextContent()).toContain('A calm, editorial system.');
      expect(screen.findByTestId('store.mine.details.summary')).toBeNull();
      expect(screen.findByTestId('store.mine.details.tags')).toBeNull();
      // Tags read as chips at rest; the field opens only for an edit.
      expect(screen.findByTestId('store.mine.details.tagChips')).not.toBeNull();
      expect(screen.getTextContent()).not.toContain('editorial, paper');
      expect(
        screen.findByTestId('store.mine.details.save')?.props.disabled,
      ).toBe(true);
      await screen.pressByTestIdAsync('store.mine.details.edit.summary');
      screen.changeTextByTestId(
        'store.mine.details.summary',
        'Cream paper, ink type, one coral accent.',
      );
      await screen.pressByTestIdAsync('store.mine.details.edit.tags');
      screen.changeTextByTestId(
        'store.mine.details.tags',
        'Editorial, paper, serif, paper',
      );
      await screen.pressByTestIdAsync('store.mine.details.edit.licence');
      await screen.pressByTestIdAsync('store.mine.details.licence:cc0');
      await screen.pressByTestIdAsync('store.mine.details.save');

      await vi.waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]!.method).toBe('PATCH');
      expect(writes[0]!.path).toBe('/v1/community-index/listings/warm-paper');
      expect(writes[0]!.body).toEqual({
        summary: 'Cream paper, ink type, one coral accent.',
        tags: ['editorial', 'paper', 'serif'],
        license: 'CC0',
      });
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.mine.details.saved')).not.toBeNull(),
      );
      expect(screen.getTextContent()).toContain('Cream paper, ink type, one coral accent.');
      expect(screen.findByTestId('store.mine.details.summary')).toBeNull();
      expect(screen.findByTestId('store.mine.details.tags')).toBeNull();
      expect(screen.getTextContent()).toContain('serif');
      // Saved details are the listing now: nothing left to save.
      expect(
        screen.findByTestId('store.mine.details.save')?.props.disabled,
      ).toBe(true);
      expect(
        screen.findByTestId('store.mine.version.6.current'),
      ).not.toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('puts the saved details back when the publisher discards the edits', async () => {
    const { screen, writes } = await open('warm-paper');
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.save')).not.toBeNull());
      expect(screen.findByTestId('store.mine.details.discard')).toBeNull();
      await screen.pressByTestIdAsync('store.mine.details.edit.title');
      await act(async () => screen.changeTextByTestId('store.mine.details.title', 'Cold Paper'));
      expect(screen.findByTestId('store.mine.details.save')?.props.disabled).toBe(false);
      await screen.pressByTestIdAsync('store.mine.details.discard');
      expect(screen.findByTestId('store.mine.details.discard')).toBeNull();
      expect(screen.findByTestId('store.mine.details.save')?.props.disabled).toBe(true);
      expect(screen.getTextContent()).toContain('Warm Paper');
      expect(screen.getTextContent()).not.toContain('Cold Paper');
      expect(writes).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('preserves stored tags across title edits and when tags are added or removed', async () => {
    const summary = '  A calm editorial system.  ';
    const tags = ['Editorial, Print', 'PAPER'];
    const listings = [listing({ summary, tags })];
    const { screen, writes } = await open('warm-paper', false, undefined, listings);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.edit.title')).not.toBeNull());
      await screen.pressByTestIdAsync('store.mine.details.edit.title');
      await act(async () => screen.changeTextByTestId('store.mine.details.title', 'Warm Paper Revised'));
      await screen.pressByTestIdAsync('store.mine.details.save');
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.saved')).not.toBeNull());
      expect.soft(writes.map(write => write.body)).toEqual([{ title: 'Warm Paper Revised' }]);
    } finally {
      await screen.unmount();
      await disposeServedHome();
    }

    const { screen: reopened, writes: laterWrites } = await open('warm-paper', false, undefined, listings);
    try {
      await vi.waitFor(() => expect(reopened.getTextContent()).toContain('Warm Paper Revised'));
      expect.soft(listings[0]).toMatchObject({ summary, tags });
      expect.soft(reopened.getTextContent()).toContain('Editorial, Print');
      await reopened.pressByTestIdAsync('store.mine.details.edit.tags');
      const field = 'store.mine.details.tags';
      await act(async () => reopened.changeTextByTestId(field, reopened.findByTestId(field)?.props.value + ', new'));
      await reopened.pressByTestIdAsync('store.mine.details.save');
      await vi.waitFor(() => expect(reopened.findByTestId('store.mine.details.saved')).not.toBeNull());
      expect(laterWrites.map(write => write.body)).toEqual([{ tags: ['Editorial, Print', 'PAPER', 'new'] }]);

      await reopened.pressByTestIdAsync('store.mine.details.edit.tags');
      await act(async () => reopened.changeTextByTestId(field, ' PAPER, Print, paper, new '));
      await reopened.pressByTestIdAsync('store.mine.details.save');
      await vi.waitFor(() => expect(reopened.findByTestId('store.mine.details.saved')).not.toBeNull());
      expect(laterWrites.map(write => write.body)).toEqual([
        { tags: ['Editorial, Print', 'PAPER', 'new'] },
        { tags: ['PAPER', 'print', 'new'] },
      ]);
    } finally {
      await reopened.unmount();
    }
  });

  it('saves and reopens restricted listing metadata with the same status and version', async () => {
    const publisherListings = [listing({ status: 'restricted', restrictionReason: 'Copyright review' })];
    const { screen, writes } = await open('warm-paper', false, undefined, publisherListings);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.edit.title')).not.toBeNull());
      await screen.pressByTestIdAsync('store.mine.details.edit.title');
      await act(async () => screen.changeTextByTestId('store.mine.details.title', 'Warm Paper Revised'));
      await screen.pressByTestIdAsync('store.mine.details.edit.summary');
      await act(async () => screen.changeTextByTestId('store.mine.details.summary', 'Corrected description.'));
      await screen.pressByTestIdAsync('store.mine.details.save');
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.saved')).not.toBeNull());
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        method: 'PATCH',
        path: '/v1/community-index/listings/warm-paper',
        body: { title: 'Warm Paper Revised', summary: 'Corrected description.' },
      });
    } finally {
      await screen.unmount();
      await disposeServedHome();
    }

    const { screen: reopened } = await open('warm-paper', false, undefined, publisherListings);
    try {
      await vi.waitFor(() => expect(reopened.getTextContent()).toContain('Warm Paper Revised'));
      expect(reopened.getTextContent()).toContain('Corrected description.');
      expect(reopened.getTextContent()).toContain('Copyright review');
      expect(reopened.findByTestId('store.mine.version.6.current')).not.toBeNull();
      expect(reopened.findByTestId('store.mine.detail.openListing')).toBeNull();
    } finally {
      await reopened.unmount();
    }
  });

  it('refreshes the addressed listing after an appeal succeeds', async () => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 2, fontScale: 1 });
    const restricted = LISTINGS.find(row => row.status === 'restricted')!;
    let reportCount = 1;
    let refuseAppeal = true;
    const { screen, writes } = await open(null, true, undefined, [], async request => {
      if (request.method === 'GET') return Response.json({
        listings: [{ ...restricted, reportCount: request.home === 'home' ? reportCount : 7 }],
      });
      if (refuseAppeal) return new Response(null, { status: 503 });
      expect(request.home).toBe('home');
      reportCount = 2;
      return Response.json({ id: 'a1' }, { status: 201 });
    }, undefined, undefined, true);
    const reports = () => [...new Set(screen.findAllByTestId('store.mine.row.pricing-page-kit.reports')
      .map(row => screen.getTextContent(row)))].sort();
    try {
      await vi.waitFor(() => expect(reports()).toEqual(['1', '7']));
      await screen.pressByTestIdAsync('store.mine.appeal');
      await vi.waitFor(() => expect(screen.findByTestId('store.appeal.details')).not.toBeNull());
      screen.changeTextByTestId('store.appeal.details', 'I created the original artwork.');
      await flushHookEffects();
      await screen.pressByTestIdAsync('store.appeal.send');
      await vi.waitFor(() => expect(screen.findByTestId('store.appeal.failure')).not.toBeNull());
      expect(reports()).toEqual(['1', '7']);

      refuseAppeal = false;
      await screen.pressByTestIdAsync('store.appeal.send');
      await vi.waitFor(() => expect(screen.findByTestId('store.appeal.done')).not.toBeNull());
      await screen.pressByTestIdAsync('store.appeal.done');
      expect(writes).toHaveLength(2);
      await vi.waitFor(() => expect(reports()).toEqual(['2', '7']));
    } finally {
      await screen.unmount();
    }
  });

  it('keeps a withdrawal when an older read of the shelf arrives after it', async () => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 2, fontScale: 1 });
    const restricted = LISTINGS.find(row => row.status === 'restricted')!;
    let stored = restricted;
    let releaseOld: (() => void) | null = null;
    let holdNextRead = false;
    const { screen, writes, reads } = await open(null, false, undefined, [], async request => {
      if (request.method === 'GET') {
        const answer = { listings: [stored] };
        if (holdNextRead) {
          holdNextRead = false;
          await new Promise<void>(resolve => { releaseOld = resolve; });
        }
        return Response.json(answer);
      }
      if (request.method === 'DELETE') { stored = { ...stored, status: 'withdrawn' }; return Response.json({ slug: stored.slug }); }
      holdNextRead = true;
      return Response.json({ id: 'a1' }, { status: 201 });
    });
    const menu = (): readonly { id: string; onPress: () => void }[] =>
      screen.root.findAll(node => node.props?.overflowTriggerTestID === `store.mine.row.${restricted.slug}.more`)[0]!.props.actions;
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`store.mine.row.${restricted.slug}`)).not.toBeNull());
      await screen.pressByTestIdAsync('store.mine.appeal');
      await vi.waitFor(() => expect(screen.findByTestId('store.appeal.details')).not.toBeNull());
      screen.changeTextByTestId('store.appeal.details', 'I created the original artwork.');
      await flushHookEffects();
      await screen.pressByTestIdAsync('store.appeal.send');
      await vi.waitFor(() => expect(releaseOld).not.toBeNull());
      await vi.waitFor(() => expect(screen.findByTestId('store.appeal.done')).not.toBeNull());
      await screen.pressByTestIdAsync('store.appeal.done');
      await act(async () => { menu().find(action => action.id === 'withdraw')!.onPress(); });
      await vi.waitFor(() => expect(writes).toHaveLength(2));
      await vi.waitFor(() => expect(menu().map(action => action.id)).toEqual(['details']));
      const before = reads();
      await act(async () => { releaseOld!(); });
      await flushHookEffects();
      await flushHookEffects();
      expect(menu().map(action => action.id)).toEqual(['details']);
      expect(before).toBe(3);
    } finally {
      await screen.unmount();
    }
  });

  it('says the listing is gone, not that publishing is off, when its changes are refused', async () => {
    const gone = t('capabilities.store.community.publish.errors.listing_unavailable');
    const { screen, writes } = await open('warm-paper', false, undefined, [], async request => request.method === 'GET'
      ? Response.json({ listings: [listing({})] })
      : Response.json({ error: 'not_found' }, { status: 404 }));
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.edit.title')).not.toBeNull());
      await screen.pressByTestIdAsync('store.mine.details.edit.title');
      await act(async () => screen.changeTextByTestId('store.mine.details.title', 'Warm Paper Revised'));
      await screen.pressByTestIdAsync('store.mine.details.save');
      await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.failure')).not.toBeNull());
      expect(screen.getTextContent(screen.findByTestId('store.mine.details.failure')!)).toContain(gone);
      await screen.pressByTestIdAsync('store.mine.withdraw');
      await vi.waitFor(() => expect(writes).toHaveLength(2));
      await vi.waitFor(() => expect(screen.getTextContent(screen.findByTestId('store.mine.withdrawGroup')!)).toContain(gone));
      expect(screen.getTextContent()).not.toContain(t('capabilities.store.community.publish.errors.not_found'));
    } finally {
      await screen.unmount();
    }
  });

  it.each([false, true])('sends an appeal from the restricted listing page (Account Service: %s)', async (remote) => {
    const { screen, writes } = await open('pricing-page-kit', remote);
    try {
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.mine.appeal')).not.toBeNull(),
      );
      expect(
        screen.getTextContent(screen.findByTestId('store.mine.restricted')!),
      ).toContain('A copyright notice from Northwind Studio.');
      await screen.pressByTestIdAsync('store.mine.appeal');
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.appeal.details')).not.toBeNull(),
      );
      screen.changeTextByTestId(
        'store.appeal.details',
        '  I drew these wireframes myself in January.  ',
      );
      // The footer's Send follows the statement once its chrome effect runs.
      await flushHookEffects();
      await screen.pressByTestIdAsync('store.appeal.send');

      await vi.waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]!.method).toBe('POST');
      expect(writes[0]!.path).toBe(
        '/v1/community-index/listings/pricing-page-kit/appeal',
      );
      expect(writes[0]!.body).toEqual({
        details: 'I drew these wireframes myself in January.',
      });
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.appeal.sent')).not.toBeNull(),
      );
    } finally {
      await screen.unmount();
    }
  });

  it.each([false, true])('withdraws only after the destructive confirm (Account Service: %s)', async (remote) => {
    const { screen, writes } = await open('warm-paper', remote);
    try {
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.mine.withdraw')).not.toBeNull(),
      );
      modal.confirm = false;
      vi.mocked(Modal.confirm).mockClear();
      screen.pressByTestId('store.mine.withdraw');
      expect(Modal.confirm).toHaveBeenCalledTimes(1);
      expect(writes).toHaveLength(0);

      modal.confirm = true;
      screen.pressByTestId('store.mine.withdraw');
      await vi.waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]!.method).toBe('DELETE');
      expect(writes[0]!.path).toBe(
        '/v1/community-index/listings/warm-paper/withdraw',
      );
      // Withdrawn: the page says so and offers no second withdrawal.
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.mine.withdraw')).toBeNull(),
      );
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    { overlap: false, edit: 'cover', refresh: 'failed', failRead: false },
    { overlap: false, edit: 'remove', refresh: 'healthy', failRead: false },
    { overlap: false, edit: 'add', refresh: false, failRead: false },
    { overlap: false, edit: 'remove', refresh: false, failRead: false },
    { overlap: false, edit: 'reorder', refresh: false, failRead: false },
    { overlap: false, edit: 'remove', refresh: false, failRead: true },
    { overlap: true, edit: 'reorder', refresh: false, failRead: false },
    { overlap: true, edit: 'remove', refresh: false, failRead: false },
  ] as const)('keeps a second editor’s picture when saving $edit (version refresh $refresh, failed read $failRead, overlap $overlap)', async ({ edit, refresh, failRead, overlap }) => {
    const { DESIGN_SYSTEM_ARTIFACT_KIND_V1: kind } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const { createValidPluginBrandPngFixture } = await import('@/dev/testkit/fixtures/pluginImageFixtures');
    const { createArtifactStoreBoundary, createPlainArtifactHttpFixture, seedAdmittedArtifactRows } =
      await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
    const { communityIndexCatalogUrlV1 } = await import('@happier-dev/protocol/registries');
    const { createPromptLibraryCatalogBoundary } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
    const { readStoreListingRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { registerCommunityIndexRoutes } = await import('../../../../../server/sources/app/api/routes/communityIndex/registerCommunityIndexRoutes');
    const { withAuthenticatedTestApp } = await import('../../../../../server/sources/app/api/testkit/sqliteFastify');
    const { db } = await import('../../../../../server/sources/storage/db');
    const { createAccountTokenForTests, createLightSqliteHarness } = await import('../../../../../server/sources/testkit/lightSqliteHarness');
    const database = await createLightSqliteHarness({
      tempDirPrefix: 'happier-store-mine-cover-', initAuth: true, initEncrypt: true,
      env: { HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' },
    });
    try {
      const publisher = await db.account.create({ data: { publicKey: 'mounted-cover-publisher', homeRole: 'owner', encryptionMode: 'plain' } });
      const token = await createAccountTokenForTests(publisher.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
      const headers = { authorization: `Bearer ${token}` };
      const path = '/v1/community-index/listings/warm-paper';
      const firstImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=', 'base64');
      const secondImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC', 'base64');
      const thirdImage = Buffer.from(createValidPluginBrandPngFixture());
      const addedImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwyJgBAAIUATmAQ8BqAAAAAElFTkSuQmCC', 'base64');
      const mediaOf = (bytes: Buffer) => ({
        key: createHash('sha256').update(bytes).digest('hex'), mediaType: 'image/png', contentBase64: bytes.toString('base64'),
      });
      const [first, second, third, added] = [mediaOf(firstImage), mediaOf(secondImage), mediaOf(thirdImage), mediaOf(addedImage)];
      const sourceBody = (designMarkdown: string) => JSON.stringify({
        v: 1, kind, designMarkdown, tokenModes: [], provenance: [], specimens: [], assets: [],
      });
      const artifactBoundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
      await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
        const created = await app.inject({
          method: 'POST', url: '/v1/community-index/listings', headers,
          payload: { slug: 'warm-paper', kind: 'designSystem', title: 'Warm Paper', version: '6',
            summary: 'Print with warm neutrals', markdownDescription: '', tags: [], category: null,
            license: 'CC0-1.0', publisherByline: 'Publisher', galleryMedia: [first, second],
            galleryKeys: [first.key, second.key], cover: first.key,
            payload: { kind: 'designSystem', state: 'published', version: '6',
              contentBase64: Buffer.from(sourceBody('The old neutrals.')).toString('base64') } },
        });
        expect(created.statusCode, created.body).toBe(201);
        let holdNextWrite = false;
        const writeHeld = createDeferred<void>();
        const releaseWrite = createDeferred<void>();
        let unavailable = false;
        let failedListingReads = 0;
        const index = async (request: ServedHomeRequest): Promise<Response> => {
          if (unavailable && request.method === 'GET' && request.path === '/v1/community-index/mine') {
            failedListingReads += 1;
            return Response.json({ error: 'not_found' }, { status: 404 });
          }
          expect(request.headers.get('authorization')).toBeTruthy();
          const url = request.url.pathname + request.url.search;
          if (holdNextWrite && request.method === 'PATCH' && url === path) {
            holdNextWrite = false;
            writeHeld.resolve();
            await releaseWrite.promise;
          }
          const response = await app.inject(request.method === 'GET' ? { method: 'GET', url, headers }
            : { method: request.method === 'PATCH' ? 'PATCH' : 'POST', url,
              headers: { ...headers, 'content-type': 'application/json' }, payload: JSON.stringify(request.body) });
          return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
        };
        const push = vi.fn();
        const catalogUrl = communityIndexCatalogUrlV1(PUBLISHER_HOME);
        const sourceId = deriveMarketplaceSourceId(catalogUrl);
        const catalog = refresh === 'failed' ? createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: {
          v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'This Home', url: catalogUrl, format: 'happier-catalog',
            kinds: ['designSystem'], enabled: true, addedAt: 1 }],
        } }] }) : null;
        const { screen: tabA, reads, writes } = await open('warm-paper', false, catalog ? page => (
          <DestinationInstanceHost tabId="my-listing" phone={false} ref={{ kind: 'store', params: {} }}
            pathname="/plugins" focused visible navigation={{ push, replace: vi.fn(), back: vi.fn(), canGoBack: () => false }}>
            {page}
          </DestinationInstanceHost>
        ) : undefined, LISTINGS, index, (requestPath, init) =>
          artifactBoundary.handle(requestPath, init) ?? catalog?.handle(requestPath, init) ?? null);
        try {
          const source = {
            id: '60d8d2b5-75a7-45ea-9fd8-421ddcbeb2ca', title: 'Warm Paper', isDecrypted: true as const,
            access: 'owner' as const, ownerAccountId: accountId,
            rawHeader: { kind, title: 'Warm Paper', publishedAs: { listingId: 'warm-paper', indexUrl: served!.homes.home!.id } },
            body: sourceBody('Use the new warm neutrals.'), headerVersion: 1, bodyVersion: 2, seq: 1, createdAt: 1, updatedAt: 2,
          };
          artifactBoundary.replaceStoredRow(createPlainArtifactHttpFixture(source, accountId));
          await act(async () => {
            getStorage().setState({ artifactsLoaded: true });
            seedAdmittedArtifactRows([source], getStorage());
          });
          await vi.waitFor(() => {
            expect(galleryOrder(tabA)).toEqual([first.key, second.key]);
            if (refresh) expect(tabA.findByTestId('store.mine.publishVersion')).not.toBeNull();
            if (refresh === 'failed') {
              expect(tabA.findByTestId('store.mine.version.6.current')).not.toBeNull();
              expect(tabA.findByTestId('store.mine.detail.openListing')).not.toBeNull();
            }
          }, { timeout: 5000 });
          await tabA.pressByTestIdAsync('store.mine.details.edit.gallery');
          if (edit === 'cover') {
            await tabA.pressByTestIdAsync(`store.gallery.tile.${second.key}`);
          } else if (edit === 'remove') {
            await chooseGalleryImageAction(tabA, first.key, 'remove');
          } else if (edit === 'reorder') {
            await chooseGalleryImageAction(tabA, second.key, 'move-earlier');
          } else {
            pickGalleryImages.mockResolvedValueOnce([
              { kind: 'web', file: new File([new Uint8Array(addedImage)], 'added.png', { type: 'image/png' }) },
            ]);
            await tabA.pressByTestIdAsync('store.gallery.add');
            await vi.waitFor(() => expect(galleryOrder(tabA)).toEqual([first.key, second.key, added.key]));
          }
          if (refresh) expect(galleryCoverState(tabA, second.key).chosen).toBe(true);

          const pendingOrder = galleryOrder(tabA);
          if (overlap) {
            holdNextWrite = true;
            await tabA.pressByTestIdAsync('store.mine.details.save');
            await writeHeld.promise;
          }

          const tabB = await renderScreen(<StoreMyListingsScreen slug="warm-paper" />);
          try {
            await vi.waitFor(() => expect(galleryOrder(tabB)).toEqual([first.key, second.key]));
            pickGalleryImages.mockResolvedValueOnce([
              { kind: 'web', file: new File([new Uint8Array(thirdImage)], 'third.png', { type: 'image/png' }) },
            ]);
            await tabB.pressByTestIdAsync('store.mine.details.edit.gallery');
            await tabB.pressByTestIdAsync('store.gallery.add');
            await vi.waitFor(() => expect(galleryOrder(tabB)).toEqual([first.key, second.key, third.key]));
            await tabB.pressByTestIdAsync('store.mine.details.save');
            await vi.waitFor(() => expect(tabB.findByTestId('store.mine.details.saved')).not.toBeNull());
          } finally {
            await tabB.unmount();
          }
          const assetPath = `${path}/assets/${third.key}`;
          expect((await app.inject(assetPath)).rawPayload).toEqual(thirdImage);

          if (refresh) {
            const alert = vi.mocked(Modal.alert);
            alert.mockClear();
            await tabA.pressByTestIdAsync('store.mine.publishVersion');
            await vi.waitFor(() => expect(tabA.findByTestId('store.publish.primary') ?? alert.mock.lastCall).toBeTruthy(), { timeout: 5000 });
            expect(alert.mock.lastCall?.[1]).toBeUndefined();
            await vi.waitFor(() => expect(tabA.findByTestId('store.publish.primary')?.props.disabled).toBe(false), { timeout: 5000 });
            unavailable = refresh === 'failed';
            await tabA.pressByTestIdAsync('store.publish.primary');
            if (refresh === 'failed') {
              await vi.waitFor(() => {
                expect(tabA.findByTestId('store.publish.result')).not.toBeNull();
                expect(failedListingReads).toBeGreaterThan(0);
              }, { timeout: 5000 });
              await tabA.pressByTestIdAsync('store.publish.done');
              expect.soft(tabA.findByTestId('store.mine.version.6.current')).toBeNull();
              expect.soft(tabA.findByTestId('store.mine.detail.openListing')).toBeNull();
              await vi.waitFor(() => expect(tabA.findByTestId('store.mine.detail.retry')).not.toBeNull());
              expect(galleryCoverState(tabA, second.key).chosen).toBe(true);
              unavailable = false;
              await tabA.pressByTestIdAsync('store.mine.detail.retry');
            }
            await vi.waitFor(() => expect(tabA.findByTestId('store.mine.version.7.current')).not.toBeNull(), { timeout: 5000 });
            await act(async () => Modal.hideAll());
            expect(galleryCoverState(tabA, second.key).chosen).toBe(true);
            if (refresh === 'failed') {
              expect(tabA.findByTestId('store.mine.detail.retry')).toBeNull();
              await vi.waitFor(() => expect(tabA.findByTestId('store.mine.detail.openListing')).not.toBeNull());
              await tabA.pressByTestIdAsync('store.mine.detail.openListing');
              expect(readStoreListingRoute(push.mock.lastCall?.[0]?.params)).toEqual({ kind: 'store', reference: {
                type: 'registryItem', kind: 'designSystem', sourceId, itemId: 'warm-paper', version: '7',
              } });
              expect(writes.filter(request => request.method === 'POST' && request.path === `${path}/versions`)).toHaveLength(1);
            }
          }
          const readsBeforeSave = reads();
          if (overlap) {
            releaseWrite.resolve();
            await vi.waitFor(() => expect(tabA.findByTestId('store.mine.details.failure')
              ?? tabA.findByTestId('store.mine.details.saved')).not.toBeNull());
            expect((await app.inject(assetPath)).rawPayload).toEqual(thirdImage);
            expect(tabA.findByTestId('store.mine.details.failure')).not.toBeNull();
            expect(tabA.getTextContent()).toContain('The pictures were changed somewhere else. Your changes are still here.');
            expect(galleryOrder(tabA)).toEqual(pendingOrder);
            expect(tabA.findByTestId('store.mine.details.save')?.props.disabled).toBe(false);
          }
          if (failRead) {
            const writesBeforeSave = writes.length;
            unavailable = true;
            await tabA.pressByTestIdAsync('store.mine.details.save');
            await vi.waitFor(() => expect(tabA.findByTestId('store.mine.details.failure')
              ?? tabA.findByTestId('store.mine.details.saved')).not.toBeNull());
            expect(tabA.findByTestId('store.mine.details.failure')).not.toBeNull();
            expect(writes).toHaveLength(writesBeforeSave);
            expect(galleryOrder(tabA)).toEqual([second.key]);
            expect(tabA.findByTestId('store.mine.details.save')?.props.disabled).toBe(false);
            unavailable = false;
          }
          await tabA.pressByTestIdAsync('store.mine.details.save');
          await vi.waitFor(() => expect(tabA.findByTestId('store.mine.details.saved')).not.toBeNull());

          const read = await app.inject({ url: '/v1/community-index/mine?slug=warm-paper', headers });
          expect(read.statusCode, read.body).toBe(200);
          const saved = read.json<{ listings: { cover: string; galleryKeys: string[] }[] }>().listings[0]!;
          const expectedKeys = {
            cover: [first.key, second.key, third.key],
            remove: [second.key, third.key],
            reorder: [second.key, first.key, third.key],
            add: [first.key, second.key, third.key, added.key],
          }[edit];
          const changedCover = edit === 'cover' || edit === 'remove';
          expect(saved.cover).toEqual(changedCover ? second.key : first.key);
          expect.soft(writes.at(-1)?.body, 'First editor’s patch').toEqual({
            ...(changedCover ? { cover: second.key } : {}),
            ...(edit === 'cover' ? {} : { galleryKeys: expectedKeys, expectedGalleryKeys: [first.key, second.key, third.key] }),
            ...(edit === 'add' ? { galleryMedia: [added] } : {}),
          });
          expect.soft(saved.galleryKeys, 'Stored picture membership after both saves').toEqual(expectedKeys);
          expect.soft(galleryOrder(tabA), 'The saving editor shows the merged gallery').toEqual(expectedKeys);
          expect.soft(reads() - readsBeforeSave, 'Reads during save').toBe(edit === 'cover' ? 0 : failRead ? 2 : 1);
          if (edit === 'add') expect((await app.inject(`${path}/assets/${added.key}`)).rawPayload).toEqual(addedImage);
          expect.soft((await app.inject(`${path}/assets/${first.key}`)).statusCode).toBe(edit === 'remove' ? 404 : 200);
          const storedAsset = await app.inject(assetPath);
          expect.soft(storedAsset.statusCode, 'The second editor’s picture remains readable').toBe(200);
          expect.soft(storedAsset.rawPayload).toEqual(thirdImage);
        } finally {
          releaseWrite.resolve();
          await tabA.unmount();
        }
      }, { authentication: 'real' });
    } finally {
      await database.close();
    }
  }, 120_000);

  it('reopens and edits a restricted gallery through the real Index without restoring public media', async () => {
    const { registerCommunityIndexRoutes } = await import('../../../../../server/sources/app/api/routes/communityIndex/registerCommunityIndexRoutes');
    const { withAuthenticatedTestApp } = await import('../../../../../server/sources/app/api/testkit/sqliteFastify');
    const { db } = await import('../../../../../server/sources/storage/db');
    const { createAccountTokenForTests, createLightSqliteHarness } = await import('../../../../../server/sources/testkit/lightSqliteHarness');
    const database = await createLightSqliteHarness({
      tempDirPrefix: 'happier-store-mine-gallery-', initAuth: true, initEncrypt: true,
      env: { HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' },
    });
    try {
      const publisher = await db.account.create({ data: { publicKey: 'mounted-gallery-publisher', homeRole: 'owner' } });
      const token = await createAccountTokenForTests(publisher.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
      const headers = { authorization: `Bearer ${token}` };
      const path = '/v1/community-index/listings/warm-paper';
      const firstImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=', 'base64');
      const secondImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC', 'base64');
      const first = createHash('sha256').update(firstImage).digest('hex');
      const second = createHash('sha256').update(secondImage).digest('hex');
      pickGalleryImages.mockResolvedValueOnce([
        { kind: 'web', file: new File([new Uint8Array(secondImage)], 'cover.png', { type: 'image/png' }) },
      ]);
      await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
        const publication = { kind: 'asset', version: '5', summary: 'Paper stickers',
          markdownDescription: '', tags: [], category: null, license: 'CC0-1.0', publisherByline: 'Publisher',
          galleryMedia: [{ key: first, mediaType: 'image/png', contentBase64: firstImage.toString('base64') }],
          galleryKeys: [first], cover: first,
          payload: { kind: 'asset', version: '5', itemType: 'sticker', items: [{ id: 'wave', label: 'Wave',
            mediaType: 'image/png', contentBase64: firstImage.toString('base64') }] } };
        for (const [slug, title] of [['warm-paper', 'Warm Paper'], ['unrelated-listing', 'Unrelated listing']]) {
          const created = await app.inject({
            method: 'POST', url: '/v1/community-index/listings', headers, payload: { ...publication, slug, title },
          });
          expect(created.statusCode, created.body).toBe(201);
        }

        const collections: string[][] = [];

        // Route only the Index's transport to real Fastify and SQLite. The suite's real Action and App state still own Save.
        const index = async (request: ServedHomeRequest): Promise<Response> => {
          expect(request.headers.get('authorization')).toBeTruthy();
          const url = request.url.pathname + request.url.search;
          if (request.method !== 'GET' && request.method !== 'PATCH') throw new Error(`Unexpected Index request: ${request.method} ${url}`);
          const response = await app.inject(request.method === 'GET' ? { method: 'GET', url, headers }
            : { method: 'PATCH', url, headers: { ...headers, 'content-type': 'application/json' },
              payload: JSON.stringify(request.body) });
          if (request.method === 'GET' && request.path === '/v1/community-index/mine' && response.statusCode === 200) {
            collections.push(response.json<{ listings: { slug: string }[] }>().listings.map(listing => listing.slug));
          }
          return new Response(response.body, {
            status: response.statusCode, headers: { 'content-type': 'application/json' },
          });
        };
        const { screen } = await open('warm-paper', false, undefined, LISTINGS, index);
        try {
          await vi.waitFor(() => expect(screen.findByTestId(`store.gallery.image.${first}`)).not.toBeNull());
          await screen.pressByTestIdAsync('store.mine.details.edit.gallery');
          await screen.pressByTestIdAsync('store.gallery.add');
          await vi.waitFor(() => expect(galleryOrder(screen)).toEqual([first, second]));
          await chooseGalleryImageAction(screen, second, 'move-earlier');
          await screen.pressByTestIdAsync(`store.gallery.tile.${second}`);
          await flushHookEffects();
          await screen.pressByTestIdAsync('store.mine.details.save');
          await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.saved')).not.toBeNull());
        } finally {
          await screen.unmount();
          await disposeServedHome();
        }
        const operatorPath = '/v1/community-index/operator/listings/warm-paper';
        const changeModeration = (operation: 'restrict' | 'restore') => app.inject({
          method: 'POST', url: `${operatorPath}/${operation}`, headers, payload: { reason: 'Gallery review' },
        });
        expect((await changeModeration('restrict')).statusCode).toBe(200);
        const firstPath = `${path}/assets/${first}`;
        const secondPath = `${path}/assets/${second}`;
        for (const mediaPath of [firstPath, secondPath]) expect((await app.inject(mediaPath)).statusCode).toBe(404);

        const { screen: reopened, writes } = await open('warm-paper', false, undefined, LISTINGS, index);
        try {
          const secondImageId = `store.gallery.image.${second}`;
          await vi.waitFor(() => expect(reopened.findByTestId(secondImageId)).not.toBeNull());
          expect(galleryOrder(reopened)).toEqual([second, first]);
          expect(galleryCoverState(reopened, second).chosen).toBe(true);
          expect(reopened.findByTestId('store.mine.version.5')).not.toBeNull();
          expect(reopened.findByTestId('store.mine.details.save')?.props.disabled).toBe(true);
          expect(writes).toEqual([]);

          expect(reopened.findByTestId(secondImageId)?.props.source.uri).toBe(`data:image/png;base64,${secondImage.toString('base64')}`);
          expect(reopened.findByTestId(`store.gallery.image.${first}`)?.props.source.uri).toBe(`data:image/png;base64,${firstImage.toString('base64')}`);
          const otherPublisher = await db.account.create({ data: { publicKey: 'mounted-other-gallery-publisher' } });
          const otherToken = await createAccountTokenForTests(otherPublisher.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
          const foreignRead = await app.inject({ url: '/v1/community-index/mine?slug=warm-paper&gallery=1',
            headers: { authorization: `Bearer ${otherToken}` } });
          expect(foreignRead.json()).toEqual({ listings: [] });
          await reopened.pressByTestIdAsync('store.mine.details.edit.gallery');
          await chooseGalleryImageAction(reopened, first, 'remove');
          await reopened.pressByTestIdAsync('store.mine.details.save');
          await vi.waitFor(() => expect(reopened.findByTestId('store.mine.details.saved')).not.toBeNull());
          expect(galleryOrder(reopened)).toEqual([second]);
          expect((await app.inject(secondPath)).statusCode).toBe(404);
          expect(collections).toEqual([
            ['warm-paper'], // First open
            ['warm-paper'], // Read before saving the new gallery
            ['warm-paper'], // Reopen after restriction
            ['warm-paper'], // Read before saving the removal
          ]);
        } finally {
          await reopened.unmount();
          await disposeServedHome();
        }
        const { screen: saved } = await open('warm-paper', false, undefined, LISTINGS, index);
        try {
          await vi.waitFor(() => expect(galleryOrder(saved)).toEqual([second]));
          expect(galleryCoverState(saved, second).chosen).toBe(true);
        } finally {
          await saved.unmount();
          await disposeServedHome();
        }
        expect((await changeModeration('restore')).statusCode).toBe(200);
        expect((await app.inject(firstPath)).statusCode).toBe(404);
        expect((await app.inject(secondPath)).rawPayload).toEqual(secondImage);
      }, { authentication: 'real' });
    } finally {
      await database.close();
    }
  // Starts the real Server and its database, like StoreAssetPackInstalled.
  }, 120_000);

  it('edits gallery, cover and category metadata via store.listing.update_metadata without creating a version', async () => {
    const first = 'a'.repeat(64);
    const second = 'b'.repeat(64);
    const publisherListings = [listing({ galleryKeys: [first, second], cover: first, category: 'editorial-systems' })];
    const { screen, writes } = await open('warm-paper', false, undefined, publisherListings);
    try {
      await vi.waitFor(
        () => expect(screen.findByTestId('store.mine.details.edit.category')).not.toBeNull(),
        { timeout: 10_000 },
      );
      // The Gallery row names the gallery once; the images beneath it carry no second heading.
      const galleryLabel = t('capabilities.store.community.publish.galleryLabel');
      expect(screen.getTextContent().split(galleryLabel).length - 1).toBe(1);
      await screen.pressByTestIdAsync('store.mine.details.edit.category');
      // Words of the publisher's own stay the choice, and no change, until another category is picked.
      const box = () => screen.findByTestId('store.mine.details.category.trigger')?.props.accessibilityLabel;
      expect(box()).toContain('editorial-systems');
      const pick = async (id: string) => {
        await screen.pressByTestIdAsync('store.mine.details.category.trigger');
        await vi.waitFor(() => expect(screen.findAllHostsByTestId(`store.mine.details.category:${id}`).length).toBeGreaterThan(0));
        await screen.pressByTestIdAsync(`store.mine.details.category:${id}`);
      };
      await pick('designSystem');
      await vi.waitFor(() => expect(box()).toContain(t('capabilities.store.kinds.designSystem.title')));
      expect(screen.findByTestId('store.mine.details.save')?.props.disabled).toBe(false);
      await pick('listed');
      await vi.waitFor(() => expect(box()).toContain('editorial-systems'));
      expect(screen.findByTestId('store.mine.details.save')?.props.disabled).toBe(true);
      await pick('designSystem');
      await screen.pressByTestIdAsync('store.mine.details.edit.gallery');
      expect(screen.getTextContent().split(galleryLabel).length - 1).toBe(1);
      expect(galleryImageAction(screen, second, 'move-earlier')).not.toBeNull();
      await chooseGalleryImageAction(screen, second, 'move-earlier');
      await screen.pressByTestIdAsync(`store.gallery.tile.${second}`);
      await flushHookEffects();
      await screen.pressByTestIdAsync('store.mine.details.save');

      await vi.waitFor(
        () => {
          const failure = screen.findByTestId('store.mine.details.failure');
          if (failure) throw new Error(`Save failed: ${String(failure.props.title)}`);
          expect(writes).toHaveLength(1);
        },
        { timeout: 10_000 },
      );
      expect(writes[0]!.method).toBe('PATCH');
      expect(writes[0]!.path).toBe('/v1/community-index/listings/warm-paper');
      expect(writes[0]!.body).toEqual({
        category: 'Design system',
        cover: second,
        galleryKeys: [second, first],
        expectedGalleryKeys: [first, second],
      });
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.mine.details.saved')).not.toBeNull(),
      );
      // Version count stays unchanged (2 versions) and save button disables after clean patch.
      expect(screen.findByTestId('store.mine.version.5')).not.toBeNull();
      expect(screen.findByTestId('store.mine.version.6')).not.toBeNull();
      expect(screen.findByTestId('store.mine.details.save')?.props.disabled).toBe(true);
    } finally {
      await screen.unmount();
      await served?.dispose();
      served = null;
    }

    const { screen: reopened, writes: reopenWrites } = await open('warm-paper', false, undefined, publisherListings);
    try {
      await vi.waitFor(() => expect(reopened.findByTestId(`store.gallery.image.${second}`)).not.toBeNull());
      const image = (key: string) => reopened.findByTestId(`store.gallery.image.${key}`)?.props.source;
      expect(image(second)).toEqual(expect.objectContaining({ uri: `https://home.example.test/v1/community-index/listings/warm-paper/assets/${second}` }));
      expect(image(first)).toEqual(expect.objectContaining({ uri: `https://home.example.test/v1/community-index/listings/warm-paper/assets/${first}` }));
      expect(galleryOrder(reopened)).toEqual([second, first]);
      expect(galleryCoverState(reopened, second).chosen).toBe(true);
      // Read-only until Edit: no image offers its operations.
      expect(galleryImageAction(reopened, first, 'remove')).toBeNull();
      expect(reopened.findByTestId('store.mine.version.5')).not.toBeNull();
      expect(reopened.findByTestId('store.mine.version.6')).not.toBeNull();
      expect(reopenWrites).toEqual([]);
    } finally {
      await reopened.unmount();
    }
  });
});
