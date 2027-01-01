import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  serveActionHomes,
  type ServedHomeRequest,
} from '@/dev/testkit/harness/actionHomesHttpHarness';
import type { CommunityIndexReportTarget } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { t } from '@/text';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ renderCustomModals: true }).module;
});

const { ModalProvider } = await import('@/modal');
const { showStoreReportSheet } = await import('./showStoreReportSheet');

const accountId = 'account-visitor';
let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;
afterEach(async () => {
  await served?.dispose();
  served = null;
  await standardCleanup();
});

async function open(answer: (request: ServedHomeRequest) => Response, target?: CommunityIndexReportTarget) {
  const posts: ServedHomeRequest[] = [];
  served = await serveActionHomes({
    homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId }],
    route: (request) => {
      if (!request.path.startsWith('/v1/community-index/listings/line-icons/'))
        return undefined;
      posts.push(request);
      return answer(request);
    },
  });
  showStoreReportSheet({
    target: target ?? { kind: 'governed', scope: { serverId: served.homes.home!.id, accountId } },
    slug: 'line-icons',
    name: 'Line icons',
  });
  const screen = await renderScreen(<ModalProvider />);
  return { screen, posts };
}

describe('Report a Store listing', () => {
  it('sends the chosen reason and details to the listing’s report route, then confirms', async () => {
    const { screen, posts } = await open(() =>
      Response.json({ id: 'r1' }, { status: 201 }),
    );
    try {
      expect(screen.findByTestId('store.report.send')?.props.disabled).toBe(
        true,
      );
      screen.changeTextByTestId(
        'store.report.details',
        '  Asks for an API key.  ',
      );
      await screen.pressByTestIdAsync('store.report.kind:malware');
      await screen.pressByTestIdAsync('store.report.send');

      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]!.path).toBe(
        '/v1/community-index/listings/line-icons/reports',
      );
      expect(posts[0]!.body).toEqual({
        kind: 'malware',
        details: 'Asks for an API key.',
      });
      await vi.waitFor(() =>
        expect(screen.findByTestId('store.report.sent')).not.toBeNull(),
      );
      expect(screen.findByTestId('store.report.send')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('sends a copyright notice only after the good-faith statement, through the notice route', async () => {
    const { screen, posts } = await open(() =>
      Response.json({ id: 'n1' }, { status: 201 }),
    );
    try {
      await screen.pressByTestIdAsync('store.report.kind:copyright_dmca');
      screen.changeTextByTestId(
        'store.report.details',
        'Mika Tanaka, https://example.test/original',
      );
      expect(screen.findByTestId('store.report.send')?.props.disabled).toBe(
        true,
      );
      await screen.pressByTestIdAsync('store.report.consent');
      await screen.pressByTestIdAsync('store.report.send');

      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]!.path).toBe(
        '/v1/community-index/listings/line-icons/reports',
      );
      expect(posts[0]!.body).toEqual({
        kind: 'copyright_dmca',
        details: 'Mika Tanaka, https://example.test/original',
      });
    } finally {
      await screen.unmount();
    }
  });

  it('sends public copyright notices anonymously through the DMCA route', async () => {
    const { screen, posts } = await open(
      () => Response.json({ id: 'n-public' }, { status: 201 }),
      { kind: 'public', catalogUrl: 'https://home.example.test/v1/community-index/catalog.json' },
    );
    try {
      await screen.pressByTestIdAsync('store.report.kind:copyright_dmca');
      screen.changeTextByTestId('store.report.details', 'Mika Tanaka, https://example.test/original');
      await screen.pressByTestIdAsync('store.report.consent');
      await screen.pressByTestIdAsync('store.report.send');

      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]!.path).toBe('/v1/community-index/listings/line-icons/dmca');
      expect(posts[0]!.body).toEqual({ details: 'Mika Tanaka, https://example.test/original' });
      expect(posts[0]!.accountId).toBeNull();
      expect(posts[0]!.headers.get('Authorization')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it.each(['community_index_not_found', null])('keeps the report when its listing is unavailable (%s)', async (code) => {
    const { screen } = await open(() => code
      ? Response.json({ error: code }, { status: 404 })
      : new Response(null, { status: 404 }),
    );
    try {
      screen.changeTextByTestId(
        'store.report.details',
        'Promotes another product.',
      );
      await screen.pressByTestIdAsync('store.report.kind:abuse');
      await screen.pressByTestIdAsync('store.report.send');

      await vi.waitFor(() =>
        expect(screen.findByTestId('store.report.failure')).not.toBeNull(),
      );
      expect(screen.getTextContent()).toContain(
        t('capabilities.store.community.publish.errors.listing_unavailable'),
      );
      expect(screen.findByTestId('store.report.details')?.props.value).toBe(
        'Promotes another product.',
      );
      expect(screen.findByTestId('store.report.send')?.props.disabled).toBe(
        false,
      );
    } finally {
      await screen.unmount();
    }
  });
});
