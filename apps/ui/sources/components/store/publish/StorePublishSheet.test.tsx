import * as React from 'react';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountDirectoryLinkReadResponseV1Schema, buildAccountDirectoryLinkHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { CommunityIndexPublishInputV1Schema, freezeRegistryWorkflowV1, parseHappierCatalogV1, readInlineHappierCatalogItemV1, type RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installBrowserClipboardBoundary } from '@/dev/testkit/harness/browserClipboardBoundary';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import {
  serveActionHomes,
  type ServedHomeRequest,
} from '@/dev/testkit/harness/actionHomesHttpHarness';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { accountDirectoryAuthCredentials } from '@/auth/storage/tokenStorage';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { setAccountServiceEndpoint } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import type { StorePublishDestination } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import type { StorePublication } from './storePublication';
import { chooseGalleryImageAction, galleryCoverState, galleryImageAction, galleryOrder } from './storeGallery.testSupport';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ renderCustomModals: true }).module;
});

const pickGalleryImages = vi.hoisted(() => vi.fn());
// The only substituted boundary is the device photo picker.
vi.mock('@/utils/files/nativePickImages', () => ({ nativePickImages: pickGalleryImages }));
// Handing a file to the device is the platform's part; what is in it stays real.
const saveClientFile = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/files/saveFileBytes', async importOriginal => ({ ...await importOriginal<object>(), saveClientFile }));

const { Modal, ModalProvider } = await import('@/modal');
const { showStorePublishSheet } = await import('./showStorePublishSheet');

// Exercise publication with the Alpha distribution's built-in catalog.
vi.hoisted(() => vi.stubEnv('EXPO_PUBLIC_HAPPIER_RELEASE_CHANNEL', 'alpha'));

const accountId = 'account-publisher';
const pack: RegistryAssetPackPayloadV1 = {
  kind: 'asset',
  version: '3',
  itemType: 'icon',
  items: [
    {
      id: 'arrow',
      label: 'Arrow',
      mediaType: 'image/png',
      contentBase64: 'AAAA',
    },
  ],
};

let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;
beforeEach(() => {
  stubBrowserEventWindowForTests('https://app.happier.test');
});
afterEach(async () => {
  Modal.hideAll();
  pickGalleryImages.mockReset();
  await served?.dispose();
  served = null;
  await standardCleanup();
});

async function open(answer: (request: ServedHomeRequest) => Response, onPublished?: () => Promise<boolean>, publicByline: string | null = null, publication: StorePublication = { registryKind: 'asset', payload: pack, removed: [] }, homeUrl = 'https://home.example.test',
  destinations?: readonly StorePublishDestination[], mine: readonly unknown[] | Promise<readonly unknown[]> = [],
  publishedAs?: { indexUrl: string; listingId: string }) {
  const posts: ServedHomeRequest[] = [];
  const catalog = createPromptLibraryCatalogBoundary();
  served = await serveActionHomes({
    homes: [{ key: 'home', serverUrl: homeUrl, accountId, currentAccount: true, profile: { name: 'Private Home Name' } }],
    route: async (request) => {
      if (request.path === '/v1/community-index/publisher-preview') return Response.json({ publicByline });
      if (request.path === '/v1/community-index/mine') return Response.json({ listings: await mine });
      if (request.path !== '/v1/community-index/listings') return await catalog.handle(request.path, { method: request.method }) ?? undefined;
      posts.push(request);
      return answer(request);
    },
  });
  showStorePublishSheet({
    scope: { serverId: served.homes.home!.id, accountId },
    name: 'Line icons',
    publication,
    onPublished,
    ...(destinations ? { destinations } : {}),
    ...(publishedAs ? { publishedAs } : {}),
  });
  const screen = await renderScreen(<ModalProvider />);
  return { screen, posts };
}

function storeFeatures(bits: Readonly<Partial<Record<'communityIndex' | 'happierCloud.publishToCommunity', boolean>>>) {
  const features = createRootLayoutFeaturesResponse();
  for (const id of ['communityIndex', 'happierCloud.publishToCommunity'] as const) {
    expect(tryWriteServerEnabledBitInPlace(features, id, bits[id] === true)).toBe(true);
  }
  return features;
}

async function pickCategory(screen: Awaited<ReturnType<typeof renderScreen>>, kind: string) {
  await screen.pressByTestIdAsync('store.publish.category.trigger');
  const row = `store.publish.category:${kind}`;
  await vi.waitFor(() => expect(screen.findAllHostsByTestId(row).length).toBeGreaterThan(0));
  await screen.pressByTestIdAsync(row);
}

async function fillListing(
  screen: Awaited<ReturnType<typeof renderScreen>>,
) {
  screen.changeTextByTestId('store.publish.summary', 'Twelve calm line icons.');
  screen.changeTextByTestId('store.publish.tags', 'icons, line,  icons ');
  await vi.waitFor(() => expect(screen.findByTestId('store.publish.byline')?.props.editable).toBe(true));
  screen.changeTextByTestId('store.publish.byline', 'Mika Tanaka');
  await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
}

describe('Publish to Store', () => {
  it.each([
    { home: 'https://api.happier.dev', slug: 'line-icons', website: true },
    { home: 'https://api-alpha.happier.dev', slug: 'fresh-alpha-icons', website: false },
    { home: 'https://api-alpha.happier.dev', slug: 'line-icons', website: false },
  ])('opens and copies the listing published to $home as $slug', async ({ home, slug, website }) => {
    const { APP_HAPPIER_COMMUNITY_SOURCE } = await import('@/registries/appRegistrySources');
    const { buildStoreListingRoute, storeListingRoutePath } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    expect(new URL(APP_HAPPIER_COMMUNITY_SOURCE.url).origin).toBe('https://api-alpha.happier.dev');
    const expectedRoute = buildStoreListingRoute({
      type: 'registryItem', kind: 'asset', sourceId: APP_HAPPIER_COMMUNITY_SOURCE.id, itemId: slug, version: '3',
    });
    const copied = vi.fn(async (_value: string) => {});
    installBrowserClipboardBoundary(copied);
    const push = vi.fn();
    const openWebsite = vi.fn();
    vi.stubGlobal('open', openWebsite);
    try {
      const { screen } = await open(() => Response.json({ slug, version: '3' }, { status: 201 }),
        undefined, null, undefined, home);
      try {
        await screen.update(<DestinationInstanceHost tabId="publish" phone={false} ref={{ kind: 'store', params: {} }}
          pathname="/plugins" focused visible navigation={{ push, replace: vi.fn(), back: vi.fn(), canGoBack: () => false }}>
          <ModalProvider />
        </DestinationInstanceHost>);
        await fillListing(screen);
        await screen.pressByTestIdAsync('store.publish.primary');
        await vi.waitFor(() => expect(screen.findByTestId('store.publish.result')).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId('store.publish.copyLink')).not.toBeNull());
        await screen.pressByTestIdAsync('store.publish.copyLink');
        if (website) {
          const href = `https://happier.dev/store#page-community-${slug}`;
          expect(copied).toHaveBeenCalledWith(href);
          expect(screen.getTextContent()).toContain(`happier.dev/store#page-community-${slug}`);
          await screen.pressByTestIdAsync('store.publish.openListing');
          expect(openWebsite).toHaveBeenCalledWith(href, '_blank', 'noopener,noreferrer');
        } else {
          await screen.pressByTestIdAsync('store.publish.openListing');
          expect(openWebsite).not.toHaveBeenCalled();
          expect(push).toHaveBeenCalledWith(expectedRoute);
          expect(copied.mock.lastCall?.[0]).toContain(storeListingRoutePath(expectedRoute));
        }
      } finally {
        await screen.unmount();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('explains why a Workflow with positional Always cannot be published', async () => {
    const wait = { kind: 'wait' as const, id: 'work', document: { text: 'Review', references: [], attachments: [] } };
    const payload = freezeRegistryWorkflowV1({ version: '1', definition: {
      version: 1, inputs: [], defaults: {}, blocks: [wait, { ...wait, id: 'cleanup', runWhen: 'always' }],
    } });
    if (!payload) throw new Error('Expected a portable Workflow');
    const { screen, posts } = await open(() => Response.json({
      error: 'legacy_run_when_requires_manual_migration',
    }, { status: 400 }), undefined, 'Public Creator', { registryKind: 'workflow', payload });
    try {
      expect(screen.getTextContent()).toContain(t('workflows.issue.legacy_run_when_requires_manual_migration'));
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(true);
      expect(posts).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('explains before publishing that recipients cannot add a bundle that needs the author’s Agent', async () => {
    const memberRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
    const payload = freezeRegistryWorkflowV1({
      version: '1',
      definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'workflow', id: 'child', workflowRef: memberRef, input: {} }] },
      members: [{
        sourceRef: memberRef, key: '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f', title: 'Review',
        definition: { version: 1, inputs: [], defaults: { agentTarget: {
          kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'my-agent',
        } }, blocks: [{ kind: 'step', id: 'review', document: { text: 'Review this', references: [], attachments: [] },
          input: [], result: { kind: 'text' } }] },
      }],
    });
    if (!payload) throw new Error('Expected a portable Workflow bundle');
    expect(payload.members?.[0]?.definition.defaults.agentTarget).toBeUndefined();
    const { screen, posts } = await open(() => Response.json({ error: 'invalid_payload' }, { status: 400 }),
      undefined, 'Public Creator', { registryKind: 'workflow', payload });
    try {
      expect(screen.getTextContent()).toContain(t('capabilities.store.community.listing.workflowNeedsMoreThanCopy'));
      expect(posts).toHaveLength(0);
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.failure')).not.toBeNull());
      // The refusal takes the line beside the button, which is always in view.
      expect(screen.findByTestId('store.publish.notice')).toBeNull();
      expect(posts).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    { content: 'changed', version: '7' },
    { content: 'unchanged', version: '6' },
  ])('names the version of a republished Design only once the Store returned it ($content content)', async ({ version }) => {
    const indexUrl = 'https://home.example.test';
    const slug = 'line-icons';
    const versions: ServedHomeRequest[] = [];
    const payload = { kind: 'designSystem' as const, state: 'published' as const, version: '1', contentBase64: 'AAAA' };
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: indexUrl, accountId, currentAccount: true }],
      route: request => {
        if (request.path === '/v1/community-index/publisher-preview') return Response.json(request.url.searchParams.get('slug') === slug
          ? { listing: { title: 'Line Icons', summary: 'Updated palette', license: 'CC0',
            publisherByline: 'Public Creator', expectedWorkflowVersion: '6', status: 'live' } }
          : { publicByline: 'Public Creator' });
        if (request.path === '/v1/community-index/listings/line-icons/versions') {
          versions.push(request);
          return Response.json({ slug, version, status: 'live' }, { status: 201 });
        }
        if (request.path === '/v1/community-index/listings') return Response.json({ error: 'slug_taken' }, { status: 409 });
      },
    });
    showStorePublishSheet({
      publishedAs: { indexUrl: served.homes.home!.id, listingId: slug },
      scope: { serverId: served.homes.home!.id, accountId },
      name: 'Line icons',
      publication: { registryKind: payload.kind, payload, removed: [] },
    });
    const screen = await renderScreen(<ModalProvider />);
    try {
      await vi.waitFor(() => {
        expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false);
        expect(screen.findByTestId('store.publish.notice')?.props.children)
          .toBe(t('capabilities.store.community.publish.publicNoticeAs', { name: 'Public Creator' }));
      });
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.result')).not.toBeNull());
      expect(versions.map(request => request.body)).toEqual([{ version: '1', payload, expectedWorkflowVersion: '6' }]);
      expect(screen.getTextContent()).toContain(`v${version}`);
    } finally {
      await screen.unmount();
    }
  });

  it('refreshes a conflicting Workflow version before publishing to the new head', async () => {
    const listingId = 'release-notes';
    const indexUrl = 'https://home.example.test';
    const payload = freezeRegistryWorkflowV1({ version: '2', definition: {
      version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'wait', id: 'release', document: { text: 'Release notes', references: [], attachments: [] } },
      ],
    } });
    if (!payload) throw new Error('Expected a portable Workflow');
    const posts: ServedHomeRequest[] = [];
    let currentVersion = '4';
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: indexUrl, accountId, currentAccount: true }],
      route: request => {
        if (request.path === '/v1/community-index/publisher-preview') return Response.json({ listing: {
          title: 'Release notes', summary: 'Prepare notes', license: 'CC0', publisherByline: 'Public Creator',
          expectedWorkflowVersion: currentVersion, status: 'live',
        } });
        if (request.path !== `/v1/community-index/listings/${listingId}/versions`) return undefined;
        posts.push(request);
        if (posts.length === 1) {
          currentVersion = '5';
          return Response.json({ error: 'version_exists' }, { status: 409 });
        }
        return Response.json({ slug: listingId, version: '6', status: 'live' }, { status: 201 });
      },
    });
    showStorePublishSheet({
      scope: { serverId: served.homes.home!.id, accountId },
      name: 'Release notes',
      publication: { registryKind: 'workflow', payload, removed: [] },
      publishedAs: { indexUrl: served.homes.home!.id, listingId },
    });
    const screen = await renderScreen(<ModalProvider />);
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Public Creator'));
      // Published before: the button says so. Which version it becomes is only known once the Store answers.
      expect(screen.getTextContent()).toContain('Publish new version');
      expect(screen.findByTestId('store.publish.notice')?.props.children)
        .toBe(t('capabilities.store.community.publish.publicNoticeAs', { name: 'Public Creator' }));
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]?.body).toEqual({ version: '2', payload, expectedWorkflowVersion: '4' });
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.preview.retry')).not.toBeNull());
      expect(screen.findByTestId('store.publish.notice')?.props.children)
        .toBe(t('capabilities.store.community.publish.errors.version_exists'));
      await screen.pressByTestIdAsync('store.publish.preview.retry');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.result')).not.toBeNull());
      expect(posts[1]?.body).toEqual({ version: '2', payload, expectedWorkflowVersion: '5' });
      expect(screen.getTextContent()).toContain('v6');
    } finally {
      await screen.unmount();
    }
  });

  it('submits the added gallery images in the displayed order with a chosen cover', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=', 'base64');
    const sand = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC', 'base64');
    const key = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    pickGalleryImages.mockResolvedValue([
      { kind: 'web', file: new File([new Uint8Array(png)], 'wave.png', { type: 'image/png' }) },
      { kind: 'web', file: new File([new Uint8Array(sand)], 'sand.png', { type: 'image/png' }) },
    ]);
    const { screen, posts } = await open(
      () => Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }), undefined, 'Public Creator',
    );
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Public Creator'));
      expect(screen.findByTestId('store.gallery.add')).not.toBeNull();
      await screen.pressByTestIdAsync('store.gallery.add');
      await vi.waitFor(() => expect(galleryOrder(screen)).toEqual([key(png), key(sand)]));
      // Two-up picture tiles: the first image is the chosen cover and says so on its picture; Add images is a tile.
      const coverWord = t('capabilities.store.community.publish.coverLabel');
      expect(galleryCoverState(screen, key(png))).toEqual({ chosen: true, label: expect.stringContaining(coverWord) });
      expect(galleryCoverState(screen, key(sand)).chosen).toBe(false);
      expect(galleryImageAction(screen, key(png), 'move-earlier')).toBeNull();
      await chooseGalleryImageAction(screen, key(sand), 'move-earlier');
      expect(galleryOrder(screen)).toEqual([key(sand), key(png)]);
      // Choosing the other picture moves the cover to it.
      await screen.pressByTestIdAsync(`store.gallery.tile.${key(sand)}`);
      expect(galleryCoverState(screen, key(sand)).chosen).toBe(true);
      await screen.pressByTestIdAsync(`store.gallery.tile.${key(png)}`);
      expect(galleryCoverState(screen, key(png))).toEqual({ chosen: true, label: expect.stringContaining(coverWord) });
      expect(screen.findByTestId('store.publish.preview.cover')?.props.source).toEqual({
        uri: `data:image/png;base64,${png.toString('base64')}`,
      });
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]?.body).toMatchObject({ galleryKeys: [key(sand), key(png)], cover: key(png),
        galleryMedia: expect.arrayContaining([png, sand].map(bytes => ({ key: key(bytes), mediaType: 'image/png',
          contentBase64: bytes.toString('base64') }))),
      });
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.result')).not.toBeNull());
      expect(screen.findByTestId('store.publish.preview.cover')?.props.source).toEqual({
        uri: `data:image/png;base64,${png.toString('base64')}`,
      });
    } finally {
      await screen.unmount();
    }
  });

  it('publishes ordered PNG candidates from the frozen Work and chooses its first frame as cover', async () => {
    const { freezePublishedDesignArtifactV1 } = await import('@happier-dev/plugins-design/published-content');
    const frame = (frameId: string, text: string) => ({
      frameId, frameRevision: 1, stylesheet: '', styles: {},
      layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text } } },
    });
    const work = {
      v: 1, kind: 'design_work.v1', roots: ['second', 'first'],
      nodes: {
        first: { kind: 'frame', title: 'First frame', children: [] },
        second: { kind: 'frame', title: 'Second frame', children: [] },
      },
      frames: { first: frame('first', 'Amber palette'), second: frame('second', 'Ocean palette') },
      viewports: [], themeModes: [], assets: [],
    };
    const payload = {
      kind: 'designTemplate' as const, version: '3',
      contentBase64: Buffer.from(freezePublishedDesignArtifactV1('designTemplate', {
        header: { kind: work.kind }, body: JSON.stringify(work),
      })).toString('base64'),
    };
    const amber = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC', 'base64');
    const ocean = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwyJgBAAIUATmAQ8BqAAAAAElFTkSuQmCC', 'base64');
    // The test runner has no browser canvas. The fake encodes each fixture based on the real compiled frame it receives.
    const styles = new Map<string, { id: string; textContent: string }>();
    vi.stubGlobal('document', {
      getElementById: (id: string) => styles.get(id) ?? null,
      head: { appendChild: (style: { id: string; textContent: string }) => styles.set(style.id, style) },
      createElement(tag: string) {
        if (tag === 'style') return { id: '', textContent: '' };
        if (tag === 'img') return { src: '', decode: async () => undefined };
        if (tag !== 'canvas') throw new Error(`Unexpected raster element ${tag}`);
        let image: Buffer | undefined;
        return {
          getContext: () => ({ fillRect: () => undefined, drawImage: (source: { src: string }) => {
            const svg = decodeURIComponent(source.src);
            image = svg.includes('Ocean palette') ? ocean : svg.includes('Amber palette') ? amber : undefined;
          } }),
          toBlob: (callback: (png: Blob | null) => void) => callback(image ? new Blob([new Uint8Array(image)], { type: 'image/png' }) : null),
        };
      },
    });
    try {
      const { screen, posts } = await open(
        () => Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }), undefined, 'Public Creator',
        { registryKind: payload.kind, payload },
      );
      try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Public Creator'));
        expect(screen.findByTestId('store.payload.preview')).toBeNull();
        await screen.pressByTestIdAsync('store.payload.exact');
        await vi.waitFor(() => expect(screen.findByTestId('store.payload.preview')).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('store.publish.primary');
        await vi.waitFor(() => expect(posts).toHaveLength(1));
        const galleryMedia = [ocean, amber].map(bytes => ({ key: createHash('sha256').update(bytes).digest('hex'),
          mediaType: 'image/png', contentBase64: bytes.toString('base64') }));
        expect(posts[0]?.body).toMatchObject({ payload, cover: galleryMedia[0]!.key,
          galleryKeys: galleryMedia.map(({ key }) => key), galleryMedia });
      } finally {
        await screen.unmount();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('previews and submits the destination public profile name without asking the publisher to type it', async () => {
    const { screen, posts } = await open(
      () => Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }),
      undefined,
      'Public Creator',
    );
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Public Creator'), { timeout: 5000 });
      expect(screen.getTextContent()).not.toContain('Private Home Name');
      expect(screen.findByTestId('store.publish.byline')?.props.value).toBe('Public Creator');
      expect(screen.findByTestId('store.publish.byline')?.props.editable).toBe(false);
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(posts[0]?.body).toMatchObject({ publisherByline: 'Public Creator' }));
    } finally {
      await screen.unmount();
    }
  });

  it('keeps the published receipt and retries saving its source link without publishing twice', async () => {
    let attempts = 0;
    const { screen, posts } = await open(
      () => Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }),
      async () => ++attempts > 1,
    );
    try {
      await fillListing(screen);
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.result')).not.toBeNull());
      expect(screen.findByTestId('store.publish.sourceLink.failed')).not.toBeNull();
      await screen.pressByTestIdAsync('store.publish.sourceLink.retry');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.sourceLink.failed')).toBeNull());
      expect(screen.getTextContent()).toContain('line-icons');
      expect(posts).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('says the copy is public under this name, and Publish sends the confirmed listing and the owner payload unchanged', async () => {
    const { screen, posts } = await open(() =>
      Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }),
    );
    try {
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(
        true,
      );
      await fillListing(screen);
      expect(screen.findByTestId('store.publish.notice')?.props.children)
        .toBe(t('capabilities.store.community.publish.publicNoticeAs', { name: 'Mika Tanaka' }));
      await screen.pressByTestIdAsync('store.publish.primary');

      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]!.accountId).toBe(accountId);
      expect(posts[0]!.body).toEqual({
        slug: 'line-icons',
        kind: 'asset',
        title: 'Line icons',
        summary: 'Twelve calm line icons.',
        markdownDescription: '',
        galleryKeys: [],
        tags: ['icons', 'line'],
        cover: null,
        category: 'Asset pack',
        license: 'CC BY 4.0',
        publisherByline: 'Mika Tanaka',
        version: '3',
        payload: pack,
      });
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.result')).not.toBeNull());
      expect(screen.getTextContent()).toContain('line-icons');
      expect(screen.findByTestId('store.publish.primary')).toBeNull();
      expect(screen.findByTestId('store.publish.mine')).not.toBeNull();
      expect(screen.findByTestId('store.publish.openListing')).toBeNull();
      expect(screen.findByTestId('store.publish.copyLink')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('offers the Store’s categories as a list, starts on the one for this kind and sends the picked one (lab share/publish)', async () => {
    const { screen, posts } = await open(() =>
      Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }),
    );
    try {
      const box = () => screen.findByTestId('store.publish.category.trigger')?.props.accessibilityLabel;
      expect(box()).toContain(t('capabilities.store.kinds.asset.title'));
      await pickCategory(screen, 'designTemplate');
      await vi.waitFor(() => expect(box()).toContain(t('capabilities.store.kinds.designTemplate.title')));
      await fillListing(screen);
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect((posts[0]!.body as { category: unknown }).category).toBe('Design template');
    } finally {
      await screen.unmount();
    }
  });

  it('publishes without a category when the person picks none', async () => {
    const { screen, posts } = await open(() =>
      Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }),
    );
    try {
      await pickCategory(screen, 'none');
      await fillListing(screen);
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect((posts[0]!.body as { category: unknown }).category).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('shows the exact frozen Workflow content, free text included, before it leaves the Account', async () => {
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const payload = freezeRegistryWorkflowV1({ version: '7', definition: { version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'wait', id: 'ship', document: { text: 'Ping ops@acme.test before shipping', references: [], attachments: [] } }] } });
    served = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }], route: () => undefined });
    showStorePublishSheet({ scope: { serverId: served.homes.home!.id, accountId }, name: 'Release flow',
      publication: { registryKind: 'workflow', payload: payload!, removed: [{ label: 'Automations', detail: 'Morning timer' }] } });
    const screen = await renderScreen(<ModalProvider />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.payload.exact')).not.toBeNull());
      expect(screen.getTextContent()).not.toContain('Ping ops@acme.test');
      expect(screen.findByTestId('store.publish.also-published')).toBeNull();
      await screen.pressByTestIdAsync('store.payload.exact');
      expect(screen.findByTestId('store.payload.exact.text')).not.toBeNull();
      expect(screen.getTextContent()).toContain('Ping ops@acme.test before shipping');
      expect(screen.getTextContent()).toContain('Morning timer');
    } finally {
      await screen.unmount();
    }
  });

  it('names what a catalog file contains once', async () => {
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const payload = freezeRegistryWorkflowV1({ version: '7', definition: { version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'wait', id: 'ship', document: { text: 'Ping before shipping', references: [], attachments: [] } }] } });
    const { screen } = await open(() => Response.json({ error: 'not_found' }, { status: 404 }), undefined, null,
      { registryKind: 'workflow', payload: payload!, removed: [] }, undefined, []);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.payload.exact')).not.toBeNull());
      expect(screen.getTextContent().split(t('capabilities.store.community.publish.file.contentTitle'))).toHaveLength(2);
    } finally {
      await screen.unmount();
    }
  });

  it('names the Prompt documents and member Workflows that go along before Publish', async () => {
    const { buildMentionRefForKindV1, MENTION_KIND_V1 } = await import('@happier-dev/protocol/runtime/input/mentionRefV1');
    const { formatInlineReferenceTokenV1 } = await import('@happier-dev/protocol/runtime/input/inlineReferenceTokenV1');
    const guides = [
      { sourceRef: '3f4455fb-7fb7-43dd-aa25-c79b9f1f065f', key: '17fb82ed-345c-461a-a587-86538a696789',
        title: 'Review guide', markdown: 'Read the contribution guide.' },
      { sourceRef: '511d99de-548e-44be-96bc-1a9d2afd3101', key: '6a77abc5-228b-44c3-921b-641d021c3df1',
        title: 'Release checklist', markdown: 'Check the release number.' },
    ];
    const references = guides.map(({ sourceRef, title }) => {
      const kind = MENTION_KIND_V1.artifact;
      const ref = buildMentionRefForKindV1(kind, sourceRef);
      return { kind, ref, token: formatInlineReferenceTokenV1({ label: title, ref }), label: title };
    });
    const memberRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
    const payload = freezeRegistryWorkflowV1({
      version: '1',
      definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'workflow', id: 'release-review', workflowRef: memberRef, input: {} }] },
      members: [{ sourceRef: memberRef, key: '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f', title: 'Release review',
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
          document: { text: references.map(row => row.token).join(' '), references, attachments: [] } }] } }],
      prompts: guides,
    });
    if (!payload) throw new Error('Expected the frozen bundle');
    served = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }], route: () => undefined });
    showStorePublishSheet({ scope: { serverId: served.homes.home!.id, accountId }, name: 'Release flow',
      publication: { registryKind: 'workflow', payload } });
    const screen = await renderScreen(<ModalProvider />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.content')).not.toBeNull());
      expect(screen.findByTestId('store.payload.exact.text')).toBeNull();
      const line = screen.findByTestId('store.publish.also-published');
      expect(line).not.toBeNull();
      for (const title of ['Review guide', 'Release checklist', 'Release review']) {
        expect(line?.props.children).toContain(title);
      }
    } finally {
      await screen.unmount();
    }
  });

  it('shows the exact frozen Wave 2 text before the author publishes', async () => {
    const payload = {
      kind: 'prompt' as const, version: '4', artifactKind: 'prompt_doc.v2',
      header: { v: 1, kind: 'prompt_doc.v2', title: 'Review' },
      body: JSON.stringify({ v: 1, markdown: 'Request two reviewers.', createdAtMs: 1, updatedAtMs: 1 }),
    };
    served = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }], route: () => undefined });
    showStorePublishSheet({ scope: { serverId: served.homes.home!.id, accountId }, name: 'Review',
      publication: { registryKind: 'prompt', payload } });
    const screen = await renderScreen(<ModalProvider />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.payload.exact')).not.toBeNull());
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(true);
      await screen.pressByTestIdAsync('store.payload.exact');
      expect(screen.getTextContent()).toContain(JSON.stringify(payload, null, 2));
    } finally {
      await screen.unmount();
    }
  });

  it('says a byline is missing the first time, and starts from the last one used after that', async () => {
    const answer = () => Response.json({ slug: 'line-icons', version: '3' }, { status: 201 });
    const first = await open(answer);
    try {
      await vi.waitFor(() => expect(first.screen.findByTestId('store.publish.byline')?.props.editable).toBe(true));
      expect(first.screen.getTextContent()).toContain(t('capabilities.store.community.publish.bylineMissing'));
      expect(first.screen.findByTestId('store.publish.primary')?.props.disabled).toBe(true);
    } finally {
      await first.screen.unmount();
    }
    Modal.hideAll();
    await served?.dispose();
    const { screen, posts } = await open(answer, undefined, null, undefined, undefined, undefined, [{ id: 'earlier', slug: 'warm-paper', kind: 'designSystem',
      status: 'live', restrictionReason: null, title: 'Warm Paper', summary: '', markdownDescription: '', galleryKeys: [], cover: null,
      tags: [], category: null, license: 'CC BY 4.0', publisherByline: 'Mika Tanaka', versions: [], reportCount: 0 }]);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.byline')?.props.value).toBe('Mika Tanaka'));
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(posts[0]?.body).toMatchObject({ publisherByline: 'Mika Tanaka' }));
    } finally {
      await screen.unmount();
    }
  });

  it('publishes under a typed byline while the previous-byline suggestion is pending', async () => {
    const mine = createDeferred<readonly unknown[]>();
    const { screen, posts } = await open(
      () => Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }),
      undefined, null, undefined, undefined, undefined, mine.promise,
    );
    try {
      await fillListing(screen);
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(posts[0]?.body).toMatchObject({ publisherByline: 'Mika Tanaka' }));
    } finally {
      mine.resolve([]);
      await screen.unmount();
    }
  });

  it('uses the selected Index’s previous byline for a new publication', async () => {
    const posts: ServedHomeRequest[] = [];
    served = await serveActionHomes({
      homes: [
        { key: 'team', serverUrl: 'https://team.example.test', accountId, currentAccount: true },
        { key: 'public', serverUrl: 'https://public.example.test', accountId, currentAccount: true },
        { key: 'new', serverUrl: 'https://new.example.test', accountId, currentAccount: true },
      ],
      route: (request) => {
        if (request.path === '/v1/community-index/publisher-preview') return Response.json({ publicByline: null });
        if (request.path === '/v1/community-index/mine') {
          if (request.home === 'new') return Response.json({ listings: [] });
          return Response.json({ listings: [{
            id: 'earlier', slug: 'warm-paper', kind: 'designSystem', status: 'live', restrictionReason: null,
            title: 'Warm Paper', summary: '', markdownDescription: '', galleryKeys: [], cover: null, tags: [],
            category: null, license: 'CC BY 4.0', versions: [], reportCount: 0,
            publisherByline: request.home === 'team' ? 'Team name' : 'Public alias',
          }] });
        }
        if (request.path === '/v1/community-index/listings' && request.method === 'POST') {
          posts.push(request);
          return Response.json({ slug: 'line-icons', version: '3' }, { status: 201 });
        }
        return undefined;
      },
    });
    const teamScope = { serverId: served.homes.team!.id, accountId };
    showStorePublishSheet({
      scope: teamScope,
      name: 'Line icons',
      publication: { registryKind: 'asset', payload: pack, removed: [] },
      destinations: [
        { kind: 'home', id: 'team', label: 'Team Index', scope: teamScope },
        { kind: 'home', id: 'public', label: 'Public Index', scope: { serverId: served.homes.public!.id, accountId } },
        { kind: 'home', id: 'new', label: 'New Index', scope: { serverId: served.homes.new!.id, accountId } },
      ],
    });
    const screen = await renderScreen(<ModalProvider />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.byline')?.props.value).toBe('Team name'));
      await screen.pressByTestIdAsync('store.publish.destination:new');
      await vi.waitFor(() => {
        expect(screen.findByTestId('store.publish.byline')?.props.editable).toBe(true);
        expect(screen.findByTestId('store.publish.byline')?.props.value).toBe('');
      });
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(true);
      await screen.pressByTestIdAsync('store.publish.destination:public');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.byline')?.props.value).toBe('Public alias'));
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toMatchObject({ home: 'public', body: { publisherByline: 'Public alias' } });
    } finally {
      await screen.unmount();
    }
  });

  it('shows no byline fact without a value, nor the listing\'s raw id under its title', async () => {
    const { screen } = await open(() => Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }));
    try {
      const facts = () => screen.getTextContent().split(t('capabilities.store.community.publish.previewHint'))[1];
      expect(screen.findByTestId('store.publish.preview.likes')?.props.accessibilityLabel)
        .toBe(t('capabilities.store.community.listing.likes', { count: 0, shown: '0' }));
      expect(facts()).toContain(t('capabilities.store.community.publish.licence'));
      expect(facts()).not.toContain(t('capabilities.store.community.publish.byline'));
      expect(screen.getTextContent()).not.toContain('line-icons');
      screen.changeTextByTestId('store.publish.byline', 'Mika T.');
      await vi.waitFor(() => expect(facts()).toContain(t('capabilities.store.community.publish.byline')));
    } finally {
      await screen.unmount();
    }
  });

  it('names the current byline in the public notice', async () => {
    const { screen } = await open(() => Response.json({ slug: 'line-icons', version: '3' }, { status: 201 }));
    try {
      await fillListing(screen);
      expect(screen.getTextContent()).toContain('“Mika Tanaka”');
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false);
      screen.changeTextByTestId('store.publish.byline', 'Mika T.');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('“Mika T.”'));
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it.each(['unlinked', 'linked'] as const)('saves a %s listing as a catalog file without publishing', async link => {
    saveClientFile.mockReset().mockResolvedValueOnce({ status: 'canceled' }).mockResolvedValueOnce({ status: 'saved' });
    // The first Action in this file loads its executor; that is not the wait under test.
    await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    // No Index answers here: a file needs none.
    const { screen, posts } = await open(() => Response.json({ error: 'not_found' }, { status: 404 }), undefined, null, undefined,
      undefined, [], [], link === 'linked' ? { indexUrl: 'https://old-index.example.test', listingId: 'original-icons' } : undefined);
    try {
      if (link === 'linked') await screen.pressByTestIdAsync('store.publish.destination:catalog-file');
      expect(screen.findByTestId('store.publish.notice')).toBeNull();
      // Nothing here is listed in a Store: no likes, and each hint speaks of the file.
      const shown = screen.getTextContent();
      expect(screen.findByTestId('store.publish.preview.likes')).toBeNull();
      for (const hint of ['previewHint', 'summaryHint', 'licenceHint', 'bylineHint', 'contentTitle', 'removedNothing'] as const) {
        expect(shown).not.toContain(t(`capabilities.store.community.publish.${hint}`));
        expect(shown).toContain(t(`capabilities.store.community.publish.file.${hint}`));
      }
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(true);
      screen.changeTextByTestId('store.publish.title', 'Дизайн');
      screen.changeTextByTestId('store.publish.summary', 'Twelve calm line icons.');
      await pickCategory(screen, 'theme');
      screen.changeTextByTestId('store.publish.byline', 'Mika Tanaka');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(saveClientFile).toHaveBeenCalledTimes(1));
      // Canceling the device's own dialog keeps the draft.
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false));
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.primary')).toBeNull());
      const { fileName, bytes } = saveClientFile.mock.calls[1]![0] as { fileName: string; bytes: Uint8Array };
      expect({ fileName, bytes }).toMatchObject(saveClientFile.mock.calls[0]![0]);
      const catalog = parseHappierCatalogV1(JSON.parse(new TextDecoder().decode(bytes)));
      const itemId = catalog.items[0]!.summary.itemId;
      expect(fileName).toBe(`${itemId}.catalog.json`);
      expect(readInlineHappierCatalogItemV1(catalog, { sourceId: 'team-catalog', kind: 'asset', itemId, fetchedAt: 1 }))
        .toMatchObject({ summary: { sourceId: 'team-catalog', title: 'Дизайн', description: 'Twelve calm line icons.', category: 'Theme',
          publisher: { name: 'Mika Tanaka' }, license: 'CC BY 4.0', version: '3', assetPackMetadata: { itemType: 'icon', itemCount: 1 } },
        payload: pack });
      expect(posts).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('publishes localized titles with distinct addresses that survive retry', async () => {
    const { screen, posts } = await open(() => Response.json({ error: 'slug_taken' }, { status: 409 }), undefined, 'Public Creator');
    try {
      async function submitTitle(title: string, count: number) {
        await React.act(async () => {
          screen.changeTextByTestId('store.publish.title', title);
        });
        await vi.waitFor(() => {
          expect(screen.findByTestId('store.publish.title')?.props.value).toBe(title);
          expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false);
        });
        await screen.pressByTestIdAsync('store.publish.primary');
        await vi.waitFor(() => expect(posts).toHaveLength(count));
        await vi.waitFor(() => expect(screen.findByTestId('store.publish.failure')).not.toBeNull());
      }
      await submitTitle('大切な資料', 1);
      await submitTitle('大切な資料', 2);
      await submitTitle('東京 1', 3);
      await submitTitle('冬 1', 4);
      await submitTitle('München', 5);
      const entries = posts.map(request => CommunityIndexPublishInputV1Schema.parse(request.body));
      expect(entries.map(entry => entry.title)).toEqual(['大切な資料', '大切な資料', '東京 1', '冬 1', 'München']);
      expect(entries[0]).toEqual(entries[1]);
      expect(new Set(entries.map(entry => entry.slug)).size).toBe(4);
      expect(entries[4]?.slug).toBe('munchen');
    } finally {
      await screen.unmount();
    }
  });

  it('keeps the draft and names the Store’s refusal when the link is taken', async () => {
    const { screen, posts } = await open(() =>
      Response.json({ error: 'slug_taken' }, { status: 409 }),
    );
    try {
      await fillListing(screen);
      await screen.pressByTestIdAsync('store.publish.primary');

      await vi.waitFor(() =>
        expect(screen.getTextContent()).toContain(
          t('capabilities.store.community.publish.errors.slug_taken'),
        ),
      );
      expect(posts).toHaveLength(1);
      expect(screen.findByTestId('store.publish.summary')?.props.value).toBe(
        'Twelve calm line icons.',
      );
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(
        false,
      );
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    { republish: false, linked: true, status: undefined },
    { republish: true, linked: true, status: undefined },
    { republish: true, linked: true, status: 'restricted' },
    { republish: true, linked: true, status: 'withdrawn' },
    { republish: true, linked: false, status: undefined },
  ])('publishes from a self-hosted Home to the selected or recorded Account Service (republish: $republish, linked: $linked, status: $status)', async ({ republish, linked, status }) => {
    const restricted = status === 'restricted';
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { APP_HAPPIER_COMMUNITY_SOURCE } = await import('@/registries/appRegistrySources');
    const cloudEndpoint = new URL(APP_HAPPIER_COMMUNITY_SOURCE.url).origin;
    const cloudIdentityId = 'srv_cloud_community';
    const directoryToken = `header.${btoa(JSON.stringify({ sub: accountId }))}.sig`;
    const scopedPublisherToken = 'scoped-publisher-token-v1';

    const cloudRequests: Array<{ path: string; query: string; method: string; auth: string | null; body: unknown }> = [];
    const homePosts: ServedHomeRequest[] = [];
    const catalog = createPromptLibraryCatalogBoundary();
    served = await serveActionHomes({
      homes: [
        { key: 'cloud', serverUrl: cloudEndpoint, accountId, serverIdentityId: cloudIdentityId, currentAccount: true },
        { key: 'home', serverUrl: 'https://self-hosted.example.test', accountId, currentAccount: true },
      ],
      route: async (request) => {
        if (request.home === 'cloud') {
          cloudRequests.push({
            path: request.path,
            query: request.url.search,
            method: request.method,
            auth: request.headers.get('authorization'),
            body: request.body,
          });
          if (request.path === '/v1/account-directory/community-index/publisher-credential') {
            return Response.json({ token: scopedPublisherToken });
          }
          if (request.path === '/v1/community-index/publisher-preview') {
            return Response.json(republish ? { listing: {
              title: 'The original Store listing', summary: 'A frozen collection', license: 'CC0', publisherByline: 'Original Byline', status,
            } } : { publicByline: 'Community Creator' });
          }
          if (request.path === (republish ? '/v1/community-index/listings/line-icons/versions' : '/v1/community-index/listings')) {
            if (status === 'withdrawn') return Response.json({ error: 'listing_unavailable' }, { status: 409 });
            return Response.json({ slug: 'line-icons', version: '3', ...(republish ? { status: restricted ? 'restricted' : 'live' } : {}) }, { status: 201 });
          }
          return undefined;
        }
        // Signing in to the Account Service linked this Home to that identity; publishing reads the link back.
        if (request.path === buildAccountDirectoryLinkHttpPathV1(cloudIdentityId)) {
          return linked ? Response.json(AccountDirectoryLinkReadResponseV1Schema.parse({ v: 1, issuerSubjectId: accountId }))
            : Response.json({ error: 'not_found' }, { status: 404 });
        }
        if (request.path === '/v1/community-index/publisher-preview') {
          return Response.json({ publicByline: 'Home Creator' });
        }
        if (request.path.startsWith('/v1/community-index/listings')) {
          homePosts.push(request);
          return Response.json({ slug: 'line-icons', version: '3' }, { status: 201 });
        }
        return await catalog.handle(request.path, { method: request.method }) ?? undefined;
      },
    });
    await TokenStorage.accountDirectoryAuthCredentials.set(
      { endpoint: cloudEndpoint, serverIdentityId: cloudIdentityId },
      { token: directoryToken },
    );

    const homeId = served.homes.home!.id;
    showStorePublishSheet({
      scope: { serverId: homeId, accountId },
      name: 'Line icons',
      publication: { registryKind: 'asset', payload: pack, removed: [] },
      ...(republish ? { publishedAs: { indexUrl: cloudEndpoint, listingId: 'line-icons' } } : {}),
      destinations: [
        { kind: 'home', id: `home:${homeId}`, label: 'Self-hosted Home', scope: { serverId: homeId, accountId } },
        {
          kind: 'account_service',
          id: `account-service:${cloudIdentityId}`,
          label: 'Happier Community (Cloud)',
          scope: { serverId: homeId, accountId },
          endpoint: cloudEndpoint,
          serverIdentityId: cloudIdentityId,
        },
      ],
    });
    const screen = await renderScreen(<ModalProvider />);
    try {
      if (!linked) {
        // The listing belongs to an identity this Home isn't linked to, so opening it already says so; trying again
        // cannot help until the Home is linked. Nothing is read from the Index or published.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('capabilities.store.community.publish.errors.home_not_linked')));
        expect(screen.getTextContent()).not.toContain('Original Byline');
        expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(true);
        expect(cloudRequests).toEqual([]);
        return;
      }
      if (republish) {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Original Byline'));
        expect(screen.getTextContent()).toContain('The original Store listing');
        expect(screen.findByTestId('store.publish.byline')).toBeNull();
        expect(screen.findByTestId('store.publish.title')).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('capabilities.store.community.publish.visibilityValue'));
        expect(screen.getTextContent()).not.toContain(t('capabilities.store.community.publish.removedNothing'));
        if (restricted) {
          const notice = screen.getTextContent(screen.findByTestId('store.publish.notice')!);
          expect(notice).toContain('not encrypted');
          expect(notice).toContain('restricted');
          expect(notice).toContain('can become public');
          expect(screen.getTextContent()).toContain(t('capabilities.store.community.mine.status.restricted'));
        } else if (status === 'withdrawn') {
          expect(screen.findByTestId('store.publish.notice')?.props.children)
            .toBe(t('capabilities.store.community.publish.errors.listing_unavailable'));
          expect(screen.getTextContent()).toContain(t('capabilities.store.community.mine.status.withdrawn'));
          expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(true);
          expect(homePosts).toHaveLength(0);
          expect(cloudRequests.some(request => request.path.endsWith('/versions'))).toBe(false);
          return;
        } else {
          expect(screen.findByTestId('store.publish.notice')).toBeNull();
        }
      } else {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Home Creator'));
        await screen.pressByTestIdAsync(`store.publish.destination:account-service:${cloudIdentityId}`);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Community Creator'));
        expect(screen.getTextContent()).not.toContain('Home Creator');
        expect(screen.getTextContent()).toContain(t('capabilities.store.community.publish.primaryTo', { name: 'Happier Community (Cloud)' }));
      }
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(false);
      await screen.pressByTestIdAsync('store.publish.primary');

      await vi.waitFor(() => expect(screen.findByTestId('store.publish.result')).not.toBeNull());
      expect(homePosts).toHaveLength(0);
      expect(cloudRequests).toHaveLength(4);
      expect(cloudRequests[0]!.path).toBe('/v1/account-directory/community-index/publisher-credential');
      expect(cloudRequests[0]!.method).toBe('POST');
      expect(cloudRequests[0]!.auth).toBe(`Bearer ${directoryToken}`);
      const publishRequest = cloudRequests.at(-1)!;
      expect(publishRequest.path).toBe(republish ? '/v1/community-index/listings/line-icons/versions' : '/v1/community-index/listings');
      expect(publishRequest.method).toBe('POST');
      expect(publishRequest.auth).toBe(`Bearer ${scopedPublisherToken}`);
      expect(cloudRequests[1]).toMatchObject({
        path: '/v1/community-index/publisher-preview', query: republish ? '?slug=line-icons' : '',
        method: 'GET', auth: `Bearer ${scopedPublisherToken}`,
      });
      if (!republish) {
        expect(publishRequest.body).toMatchObject({ publisherByline: 'Community Creator' });
      }
      expect(screen.getTextContent()).toContain('Happier Community (Cloud)');
      if (restricted) {
        expect(screen.findByTestId('store.publish.copyLink')).toBeNull();
        expect(screen.findByTestId('store.publish.openListing')).toBeNull();
        expect(screen.findByTestId('store.publish.mine')).not.toBeNull();
      } else {
        await vi.waitFor(() => expect(screen.findByTestId('store.publish.copyLink')).not.toBeNull());
      }
    } finally {
      await screen.unmount();
    }
  });

  it.each([
    { others: 'no other destination', cloud: 'publish-cloud-alone' },
    { others: 'another destination', cloud: 'publish-cloud-beside' },
  ])('stays with the listing while its Store gives no answer, and republishes there after Retry ($others)', async ({ others, cloud }) => {
    const cloudEndpoint = `https://${cloud}.example.test`;
    const cloudIdentityId = `srv_${cloud}`;
    let answers = false;
    const versions: ServedHomeRequest[] = [];
    served = await serveActionHomes({
      homes: [
        { key: 'cloud', serverUrl: cloudEndpoint, accountId, serverIdentityId: cloudIdentityId, currentAccount: true },
        { key: 'home', serverUrl: 'https://self-hosted.example.test', accountId, currentAccount: true },
      ],
      route: request => {
        if (request.home === 'home') return request.path === buildAccountDirectoryLinkHttpPathV1(cloudIdentityId)
          ? Response.json(AccountDirectoryLinkReadResponseV1Schema.parse({ v: 1, issuerSubjectId: accountId })) : undefined;
        if (request.path === '/v1/features') return answers ? Response.json(storeFeatures({ communityIndex: true })) : Response.json({}, { status: 503 });
        if (request.path === '/v1/account-directory/community-index/publisher-credential') return Response.json({ token: 'publisher-token' });
        if (request.path === '/v1/community-index/publisher-preview') return Response.json({ listing: {
          title: 'The original Store listing', summary: 'Line icons', license: 'CC0', publisherByline: 'Original Byline' } });
        if (request.path !== '/v1/community-index/listings/line-icons/versions') return undefined;
        versions.push(request);
        return Response.json({ slug: 'line-icons', version: '3', status: 'live' }, { status: 201 });
      },
    });
    await setAccountServiceEndpoint({ url: cloudEndpoint, serverIdentityId: cloudIdentityId, source: 'user' });
    await accountDirectoryAuthCredentials.set({ endpoint: cloudEndpoint, serverIdentityId: cloudIdentityId },
      { token: `header.${btoa(JSON.stringify({ sub: accountId }))}.sig` });
    const scope = { serverId: served.homes.home!.id, accountId };
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready',
      features: storeFeatures({ 'happierCloud.publishToCommunity': true, communityIndex: others === 'another destination' }) } });
    showStorePublishSheet({
      scope, name: 'Line icons', publication: { registryKind: 'asset', payload: pack, removed: [] },
      publishedAs: { indexUrl: cloudEndpoint, listingId: 'line-icons' },
      destinations: others === 'another destination' ? [{ kind: 'home', id: `home:${scope.serverId}`, label: 'Self-hosted Home', scope }] : [],
    });
    const screen = await renderScreen(<ModalProvider />);
    try {
      const name = t('capabilities.store.community.publish.destinationAccountService');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.failure')).not.toBeNull());
      expect(screen.getTextContent()).toContain(t('promptLibrary.registriesStatus.unreachableSource', { source: name }));
      expect(screen.getTextContent()).not.toContain('Self-hosted Home');
      expect(screen.findByTestId('store.publish.primary')?.props.disabled).toBe(true);

      // The file stays a choice of its own, and choosing the Store again comes back to its state.
      await screen.pressByTestIdAsync('store.publish.destination:catalog-file');
      expect(screen.findByTestId('store.publish.summary')).not.toBeNull();
      expect(screen.findByTestId('store.publish.failure')).toBeNull();
      await screen.pressByTestIdAsync('store.publish.destination:saved');
      expect(screen.findByTestId('store.publish.summary')).toBeNull();

      answers = true;
      await screen.pressByTestIdAsync('store.publish.destination.recover');
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Original Byline'));
      expect(screen.findByTestId('store.publish.destination:catalog-file')).toBeNull();
      await screen.pressByTestIdAsync('store.publish.primary');
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.result')).not.toBeNull());
      expect(versions).toHaveLength(1);
    } finally {
      await screen.unmount();
      await accountDirectoryAuthCredentials.remove({ endpoint: cloudEndpoint, serverIdentityId: cloudIdentityId });
    }
  });

  it('says an item’s listing is gone while this Home still publishes', async () => {
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: request => request.path === '/v1/community-index/publisher-preview' ? Response.json({ error: 'not_found' }, { status: 404 }) : undefined,
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready', features: storeFeatures({ communityIndex: true }) } });
    showStorePublishSheet({
      scope, name: 'Line icons', publication: { registryKind: 'asset', payload: pack, removed: [] },
      publishedAs: { indexUrl: scope.serverId, listingId: 'line-icons' },
      destinations: [{ kind: 'home', id: `home:${scope.serverId}`, label: 'Self-hosted Home', scope }],
    });
    const screen = await renderScreen(<ModalProvider />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.failure')).not.toBeNull());
      expect(screen.getTextContent()).toContain(t('capabilities.store.community.publish.errors.listing_unavailable'));
      expect(screen.getTextContent()).not.toContain(t('capabilities.store.community.publish.errors.not_found'));
    } finally {
      await screen.unmount();
    }
  });

  it('says that publishing is off for an item listed in this Home’s Store', async () => {
    served = await serveActionHomes({
      homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true }],
      route: () => undefined,
    });
    const scope = { serverId: served.homes.home!.id, accountId };
    primeServerFeaturesSnapshot({ serverId: scope.serverId, snapshot: { status: 'ready', features: storeFeatures({ communityIndex: false }) } });
    showStorePublishSheet({
      scope, name: 'Line icons', publication: { registryKind: 'asset', payload: pack, removed: [] },
      publishedAs: { indexUrl: scope.serverId, listingId: 'line-icons' }, destinations: [],
    });
    const screen = await renderScreen(<ModalProvider />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('store.publish.failure')).not.toBeNull());
      expect(screen.getTextContent()).toContain(t('capabilities.store.community.publish.errors.not_found'));
      expect(screen.getTextContent()).toContain(t('capabilities.store.community.publish.listedOnValue'));
      // Only somebody who manages this Home can turn it on.
      expect(screen.findByTestId('store.publish.destination.recover')).toBeNull();
      expect(screen.findByTestId('store.publish.destination:catalog-file')).not.toBeNull();
    } finally {
      await screen.unmount();
    }
  });
});
