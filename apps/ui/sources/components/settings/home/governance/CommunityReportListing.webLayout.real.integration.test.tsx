// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Skia draws through a native module, absent from a DOM test.
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
// The app's update state is a native module boundary.
vi.mock('expo-updates', async () => (await import('@/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
// The Home's socket transport is a network boundary, owned by the connection harness.
vi.mock('socket.io-client', async original =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
vi.mock('react-native-reanimated', async () => {
  const mock = (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock();
  const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  return { ...mock, default: { ...mock.default, View: native.View, Text: native.Text, ScrollView: native.ScrollView } };
});

installWebLayoutBridge();
const { CommunityReportListing } = await import('./CommunityReportListing');
const { ItemList } = await import('@/components/ui/lists/ItemList');

type ListingProps = React.ComponentProps<typeof CommunityReportListing>;
type Listing = Extract<NonNullable<ListingProps['result']>, { kind: 'succeeded' }>['value'];

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1EAAAAASUVORK5CYII=';
const key = 'a'.repeat(64);
const listing: Listing = {
  id: 'copper-orchard', status: 'restricted', comparison: null, versions: [], history: { items: [], nextCursor: null },
  gallery: [{ key, mediaType: 'image/png', contentBase64: PNG }],
  preview: {
    summary: { sourceId: 'community', kind: 'prompt', itemId: 'copper-orchard', title: 'Copper Orchard', version: '1.0.0' },
    payload: { kind: 'prompt', version: '1.0.0', artifactKind: 'prompt_doc.v1', header: {}, body: 'Draw calm copper branches.' },
    fetchedAt: 1,
    listingDetails: { markdownDescription: 'Copper branches.', tags: ['orchard'], galleryKeys: [key] },
  },
};

it.each([390, 1440])('stands a reported listing’s contents on the card’s inner margin, with its pictures (%i px)', async width => {
  const paneWidth = Math.min(width, 420);
  const container = document.createElement('div');
  host = container;
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<View style={{ width: paneWidth, height: 900 }}><ItemList>
    <CommunityReportListing lifetime={{ scope: { serverId: 'home', accountId: 'operator' }, isCurrent: () => true } as ListingProps['lifetime']}
      reportId="report" result={{ kind: 'succeeded', value: listing }} retry={() => {}} beginComparisonRead={() => () => {}} />
  </ItemList></View>));
  await vi.waitFor(() => expect(container.querySelector('[data-testid="store.payload.exact"]')).not.toBeNull());
  const layout = await measureWebLayout(container, { viewport: { width, height: 900 }, settle: replay => act(replay),
    ...(process.env.HAPPIER_TEST_SCREENSHOT_DIR ? { screenshotPath: `${process.env.HAPPIER_TEST_SCREENSHOT_DIR}/report-${width}.png` } : {}) });
  const contents = layout.rect('store.payload.exact');
  const pictures = layout.rect('store.listing.gallery');
  expect(contents.left).toBeCloseTo(pictures.left, 0);
  expect(contents.bottom).toBeLessThanOrEqual(pictures.top);
});
