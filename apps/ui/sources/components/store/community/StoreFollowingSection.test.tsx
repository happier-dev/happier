import * as React from 'react';
import { Text } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace/marketplaceSourceRegistryV1';
import { HAPPIER_COMMUNITY_SOURCE_ID, type RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';

import { findTestInstanceByTypeContainingText, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainPromptLibraryCatalogHomeFixture } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import {
  primeServerFeaturesSnapshot,
  resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

const { StoreFollowingSection } = await import('./StoreFollowingSection');

const FOLLOWED_LISTINGS: readonly RegistryItemSummaryV1[] = [
  {
    sourceId: 'community',
    kind: 'workflow',
    itemId: 'nightly-triage',
    title: 'Nightly Triage',
    description: 'Summarizes open PRs every morning.',
    version: '2',
    publisher: { name: 'Ana Ruiz', accountId: 'creator-1' },
  },
  {
    sourceId: 'community',
    kind: 'designSystem',
    itemId: 'warm-paper',
    title: 'Warm Paper',
    description: 'Calm editorial tokens.',
    version: '6',
    publisher: { name: 'Tomasz', accountId: 'creator-2' },
  },
];

let served: Awaited<ReturnType<typeof createPlainPromptLibraryCatalogHomeFixture>> | null = null;
afterEach(async () => {
  await served?.dispose();
  served = null;
  resetServerFeaturesClientForTests();
  await standardCleanup();
});

async function mountFollowing(options: Readonly<{
  enabled?: boolean;
  listings?: readonly RegistryItemSummaryV1[];
  status?: number;
  homeUrl?: string;
  onOpenListing?: (listing: RegistryItemSummaryV1) => void;
}> = {}) {
  let reads = 0;
  const features = createRootLayoutFeaturesResponse();
  if (!tryWriteServerEnabledBitInPlace(features, 'communityIndex', options.enabled ?? true)) {
    throw new Error('Unable to set communityIndex feature bit');
  }
  served = await createPlainPromptLibraryCatalogHomeFixture(options.homeUrl ?? HAPPIER_CLOUD_ORIGIN, {
    key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
  }, 'updated', {
    serverFeatures: features,
    handleRequest: async path => {
      if (path !== '/v1/community-index/following') return null;
      reads += 1;
      if (options.status && options.status >= 400) {
        return Response.json({ error: 'community_index_not_found' }, { status: options.status });
      }
      return Response.json({ listings: options.listings ?? FOLLOWED_LISTINGS });
    },
  });
  primeServerFeaturesSnapshot({
    serverId: served.home.id,
    snapshot: { status: 'ready', features },
  });
  await served.hydrateAccountSettings();
  const screen = await renderScreen(
    <StoreFollowingSection onOpenListing={options.onOpenListing} />,
  );
  return { screen, reads: () => reads };
}

describe('Store → Following section (community.following.list)', () => {
  it('loads followed creators listings once through community.following.list and opens a selected listing', async () => {
    const opened: RegistryItemSummaryV1[] = [];
    const { screen, reads } = await mountFollowing({
      onOpenListing: (item) => { opened.push(item); },
    });
    await vi.waitFor(() => {
      expect(
        screen.findByTestId('store.following.row.nightly-triage'),
        `reads=${reads()} section=${Boolean(screen.findByTestId('store.following.section'))} error=${Boolean(screen.findByTestId('store.following.error'))} empty=${Boolean(screen.findByTestId('store.following.empty'))}`,
      ).not.toBeNull();
    }, { timeout: 4000 });
    expect(reads()).toBe(1);
    const firstRow = screen.findByTestId('store.following.row.nightly-triage')!;
    expect(findTestInstanceByTypeContainingText(firstRow, Text, 'Nightly Triage')).toBeDefined();
    expect(findTestInstanceByTypeContainingText(firstRow, Text, 'Ana Ruiz')).toBeDefined();
    await screen.pressByTestIdAsync('store.following.row.nightly-triage');
    expect(opened.map((item) => item.itemId)).toEqual(['nightly-triage']);
    expect(opened[0]?.sourceId).toBe(HAPPIER_COMMUNITY_SOURCE_ID);
  });

  it("opens a followed creator's listing from the Index of the person's own Home", async () => {
    const opened: RegistryItemSummaryV1[] = [];
    const { screen } = await mountFollowing({ homeUrl: 'https://home.example.test', onOpenListing: item => { opened.push(item); } });
    await vi.waitFor(() => expect(screen.findByTestId('store.following.row.nightly-triage')).not.toBeNull(), { timeout: 4000 });
    await screen.pressByTestIdAsync('store.following.row.nightly-triage');
    expect(opened[0]?.sourceId).toBe(deriveMarketplaceSourceId('https://home.example.test/v1/community-index/catalog.json'));
  });

  it('offers Retry when the Index does not answer', async () => {
    const { screen, reads } = await mountFollowing({ status: 503 });
    await vi.waitFor(() => expect(screen.findByTestId('store.following.error')).not.toBeNull());
    await screen.pressByTestIdAsync('store.following.error-action');
    await vi.waitFor(() => expect(reads()).toBe(2));
    expect(screen.findByTestId('store.following.row.nightly-triage')).toBeNull();
  });

  it('shows a quiet empty state when no followed creators have published listings', async () => {
    const { screen, reads } = await mountFollowing({ listings: [] });
    await vi.waitFor(() => {
      expect(
        screen.findByTestId('store.following.empty'),
        `reads=${reads()} section=${Boolean(screen.findByTestId('store.following.section'))} error=${Boolean(screen.findByTestId('store.following.error'))}`,
      ).not.toBeNull();
    }, { timeout: 4000 });
    expect(reads()).toBe(1);
  });

  it('fails closed with zero network requests when communityIndex is disabled', async () => {
    const { screen, reads } = await mountFollowing({ enabled: false });
    expect(screen.findByTestId('store.following.section')).toBeNull();
    expect(reads()).toBe(0);
  });
});
