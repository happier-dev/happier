import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import type { RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
  primeServerFeaturesSnapshot,
  resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { getStorage } from '@/sync/domains/state/storage';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

const { StoreFollowingSection } = await import('./StoreFollowingSection');

const accountId = 'account-follower';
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

let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;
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
  onOpenListing?: (listing: RegistryItemSummaryV1) => void;
}> = {}) {
  let reads = 0;
  const features = createRootLayoutFeaturesResponse();
  if (!tryWriteServerEnabledBitInPlace(features, 'communityIndex', options.enabled ?? true)) {
    throw new Error('Unable to set communityIndex feature bit');
  }
  served = await serveActionHomes({
    homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId }],
    route: (request) => {
      if (request.path === '/v1/features') return Response.json(features);
      if (request.path !== '/v1/community-index/following') return undefined;
      reads += 1;
      if (options.status && options.status >= 400) {
        return Response.json({ error: 'community_index_not_found' }, { status: options.status });
      }
      return Response.json({ listings: options.listings ?? FOLLOWED_LISTINGS });
    },
  });
  const serverId = served.homes.home!.id;
  primeServerFeaturesSnapshot({
    serverId,
    snapshot: { status: 'ready', features },
  });
  const scope = { serverId, accountId };
  getStorage().setState({ profileScope: scope, settingsScope: scope });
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
    expect(screen.getTextContent(firstRow)).toContain('Nightly Triage');
    expect(screen.getTextContent(firstRow)).toContain('Ana Ruiz');
    await screen.pressByTestIdAsync('store.following.row.nightly-triage');
    expect(opened.map((item) => item.itemId)).toEqual(['nightly-triage']);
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
