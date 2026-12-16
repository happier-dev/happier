import * as React from 'react';
import { Dimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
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

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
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
    { version: '5', changelog: 'Pricing block.', createdAt: 1_700_000_000_000 },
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
afterEach(async () => {
  await served?.dispose();
  served = null;
  modal.confirm = true;
  resetServerFeaturesClientForTests();
  vi.restoreAllMocks();
  await standardCleanup();
});

async function open(slug: string | null, remote = false, host: (page: React.ReactElement) => React.ReactElement = (page) => page) {
  const writes: ServedHomeRequest[] = [];
  let reads = 0;
  const features = createRootLayoutFeaturesResponse();
  if (!tryWriteServerEnabledBitInPlace(features, 'communityIndex', !remote)
    || !tryWriteServerEnabledBitInPlace(features, 'happierCloud.publishToCommunity', remote))
    throw new Error('Unable to enable the Community Index');
  const endpoint = 'https://community.example.test';
  const serverIdentityId = 'srv_community_publisher';
  served = await serveActionHomes({
    homes: [
      { key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true },
      ...(remote ? [{ key: 'community', serverUrl: endpoint, serverIdentityId, accountId: 'publisher-at-service', currentAccount: true }] : []),
    ],
    route: (request) => {
      if (request.path === '/v1/features') return Response.json(features);
      if (request.home === 'community' && request.path === '/v1/account-directory/community-index/publisher-credential') {
        return Response.json({ token: 'community-publisher-credential' });
      }
      if (!request.path.startsWith('/v1/community-index/')) return undefined;
      if (remote && (request.home !== 'community' || request.headers.get('authorization') !== 'Bearer community-publisher-credential')) {
        return Response.json({ error: 'not_found' }, { status: 404 });
      }
      if (request.path === '/v1/community-index/mine') {
        reads += 1;
        return Response.json({ listings: LISTINGS });
      }
      writes.push(request);
      if (request.path.endsWith('/appeal'))
        return Response.json({ id: 'a1' }, { status: 201 });
      const slugOf = request.path.split('/')[4];
      return Response.json({ slug: slugOf });
    },
  });
  if (remote) {
    await setAccountServiceEndpoint({ url: endpoint, serverIdentityId, source: 'user' });
    const token = `header.${btoa(JSON.stringify({ sub: 'publisher-at-service' }))}.sig`;
    await TokenStorage.accountDirectoryAuthCredentials.set({ endpoint, serverIdentityId }, { token });
  }
  const serverId = served.homes.home!.id;
  primeServerFeaturesSnapshot({
    serverId,
    snapshot: { status: 'ready', features },
  });
  const scope = { serverId, accountId };
  getStorage().setState({ profileScope: scope, settingsScope: scope });
  const screen = await renderScreen(
    <>
      {host(<StoreMyListingsScreen slug={slug} />)}
      <ModalProvider />
    </>,
  );
  return { screen, writes, reads: () => reads };
}

describe('Store → My listings', () => {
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
        expect(screen.findByTestId('store.mine.details.title')).not.toBeNull(),
      );
      expect(
        screen.findByTestId('store.mine.details.save')?.props.disabled,
      ).toBe(true);
      screen.changeTextByTestId(
        'store.mine.details.summary',
        'Cream paper, ink type, one coral accent.',
      );
      screen.changeTextByTestId(
        'store.mine.details.tags',
        'Editorial, paper, serif, paper',
      );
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

  it.each([false, true])('sends an appeal from the restricted listing page (Account Service: %s)', async (remote) => {
    const { screen, writes } = await open('pricing-page-kit', remote);
    try {
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.mine.appeal')).not.toBeNull(),
      );
      expect(
        screen.getTextContent(screen.findByTestId('store.mine.restricted')!),
      ).toContain('A copyright notice from Northwind Studio.');
      // A restricted listing's details can't change until an operator restores it.
      expect(
        screen.findByTestId('store.mine.details.save')?.props.disabled,
      ).toBe(true);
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

  it('edits gallery, cover and category metadata via store.listing.update_metadata without creating a version', async () => {
    const { screen, writes } = await open('warm-paper');
    try {
      await vi.waitFor(
        () => expect(screen.findByTestId('store.mine.details.category')).not.toBeNull(),
        { timeout: 10_000 },
      );
      screen.changeTextByTestId('store.mine.details.category', 'editorial-systems');
      screen.changeTextByTestId('store.mine.details.cover', 'cover-hero.png');
      screen.changeTextByTestId('store.mine.details.gallery', 'shot-1.png, shot-2.png, shot-1.png');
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
        category: 'editorial-systems',
        cover: 'cover-hero.png',
        galleryKeys: ['shot-1.png', 'shot-2.png'],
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
    }
  });
});
