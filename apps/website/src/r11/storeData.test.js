import { describe, expect, it } from 'vitest';
import { communityIndexListingUrlV1 } from '@happier-dev/protocol/registries';

import { createStoreData } from './storeData.js';

const CATALOG_URL = 'https://api.happier.dev/v1/community-index/catalog.json';

describe('Store listing navigation', () => {
  it('keeps what Happier Community last listed when it stops answering', async () => {
    let answer = () => new Response('', { status: 503 });
    const store = createStoreData(async url => url === CATALOG_URL ? answer()
      : Response.json({ kinds: {}, sources: {}, items: [], total: 0, pageSize: 24 }));
    await expect(store.index()).resolves.toMatchObject({ communityUnavailable: true, total: 0 });

    answer = () => Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary: {
      sourceId: 'builtin:happier-community', kind: 'theme', itemId: 'starlight', title: 'Starlight', version: '2' } }] });
    expect((await store.index()).communityUnavailable).toBeUndefined();

    answer = () => { throw new TypeError('Failed to fetch'); };
    await expect(store.index()).resolves.toMatchObject({ communityUnavailable: true, total: 1, items: [{ title: 'Starlight' }] });
    await expect(store.search('theme')).resolves.toMatchObject({ items: [{ title: 'Starlight' }] });
  });

  it('revalidates each Community visit and retains static catalog reads', async () => {
    const calls = [];
    const listing = new URL(communityIndexListingUrlV1(CATALOG_URL, 'starlight'));
    listing.searchParams.set('creatorProfile', '1');
    listing.searchParams.set('workflowPreview', '1');
    let status = 'live';
    const store = createStoreData(async (url, init) => {
      calls.push({ url, cache: init?.cache });
      if (url === CATALOG_URL) return Response.json({ v: 1, kind: 'happier-catalog', items: [] });
      if (url !== listing.href) return Response.json({ kinds: {}, sources: {}, items: [], total: 0 });
      if (status === 'restricted') return Response.json({ status, reason: 'Under review' }, { status: 403 });
      if (status === 'not_found') return Response.json({ status }, { status: 404 });
      return Response.json({
        status: 'live',
        summary: { sourceId: 'builtin:happier-community', kind: 'theme', itemId: 'starlight', title: 'Starlight', version: '2' },
        markdownDescription: 'A dark theme', galleryKeys: [], cover: null, creatorAccountId: null,
        versions: [{ version: '2', changelog: null, createdAt: 1 }],
      });
    });
    await store.index();
    await expect(store.detail('item-community-starlight')).resolves.toMatchObject({ title: 'Starlight', version: '2' });
    status = 'restricted';
    await expect(store.detail('item-community-starlight')).resolves.toMatchObject({ status: 'restricted', reason: 'Under review' });
    status = 'not_found';
    await expect(store.detail('item-community-starlight')).resolves.toEqual({ status: 'not_found' });
    await store.index();
    expect(calls).toEqual([
      { url: '/r11/data/store/index.json', cache: undefined },
      { url: CATALOG_URL, cache: 'no-cache' },
      { url: listing.href, cache: 'no-cache' },
      { url: listing.href, cache: 'no-cache' },
      { url: listing.href, cache: 'no-cache' },
      { url: CATALOG_URL, cache: 'no-cache' },
    ]);
  });

  it('surfaces a rejected listing request without retrying without Workflow steps', async () => {
    const itemId = 'rejected-listing';
    const store = createStoreData(async url => {
      if (new URL(url).searchParams.get('workflowPreview') === '1') {
        return Response.json({ error: 'invalid_query' }, { status: 400 });
      }
      return Response.json({ status: 'not_found' }, { status: 404 });
    });
    await expect(store.detail(`item-community-${itemId}`)).rejects.toThrow('Community listing 400');
  });

  it('opts into a disclosed creator profile while accepting older detail responses and refusing another listing', async () => {
    const itemId = 'profiled-listing';
    const listingUrl = new URL(communityIndexListingUrlV1(CATALOG_URL, itemId));
    listingUrl.searchParams.set('creatorProfile', '1');
    listingUrl.searchParams.set('workflowPreview', '1');
    let responseKind = 'disclosed';
    const detail = (summaryItemId, creatorProfile) => ({
      status: 'live',
      summary: {
        sourceId: 'builtin:happier-community', kind: 'workflow', itemId: summaryItemId,
        title: 'Profiled listing', version: '1', publisher: { name: 'Creator profile' },
      },
      markdownDescription: 'A linked creator listing', galleryKeys: [], cover: null, creatorAccountId: 'creator-account',
      versions: [{ version: '1', changelog: null, createdAt: 1 }],
      ...(creatorProfile ? { creatorProfile } : {}),
    });
    const store = createStoreData(async (url) => {
      if (url !== listingUrl.href) throw new Error(`Unexpected listing request ${url}`);
      if (responseKind === 'wrong_identity') return Response.json(detail('different-listing'));
      if (responseKind === 'older') return Response.json(detail(itemId));
      return Response.json(detail(itemId, {
        profileUrl: 'https://profiles.example.test/@creator_profile',
        avatarUrl: 'https://files.example.test/account/creator/avatar.png',
      }));
    });

    await expect(store.detail(`item-community-${itemId}`)).resolves.toMatchObject({
      publisher: { name: 'Creator profile' },
      creatorProfile: {
        profileUrl: 'https://profiles.example.test/@creator_profile',
        avatarUrl: 'https://files.example.test/account/creator/avatar.png',
      },
    });

    responseKind = 'older';
    await expect(store.detail(`item-community-${itemId}`)).resolves.not.toHaveProperty('creatorProfile');

    responseKind = 'wrong_identity';
    await expect(store.detail(`item-community-${itemId}`)).rejects.toThrow('Community listing identity does not match the request');
  });

  it('merges live Community catalog summaries into index and search, with clean offline fallback', async () => {
    const liveSummary = {
      sourceId: 'builtin:happier-community',
      kind: 'workflow',
      itemId: 'fresh-release-flow',
      title: 'Fresh Release Flow',
      description: 'Published after site build',
      version: '1.0.0',
      updatedAt: Date.UTC(2026, 11, 9),
    };
    const store = createStoreData(async (url) => {
      if (url === '/r11/data/store/index.json') {
        return Response.json({
          total: 1,
          pageSize: 40,
          kinds: { workflow: { count: 1, pages: 1, sources: [] } },
          sources: {},
          items: [{ slug: 'item-workflow-0123456789abcdef0123', kind: 'workflow', itemId: 'static-flow', title: 'Static Flow' }],
        });
      }
      if (url === CATALOG_URL) {
        return Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary: liveSummary }] });
      }
      if (url === '/r11/data/store/search/workflow.json') {
        return Response.json({ items: [{ slug: 'item-workflow-0123456789abcdef0123', kind: 'workflow', itemId: 'static-flow', title: 'Static Flow' }] });
      }
      return new Response('not found', { status: 404 });
    });

    const index = await store.index();
    expect(index.items.map(i => i.slug)).toContain('item-community-fresh-release-flow');
    expect(index.kinds.workflow.count).toBe(2);
    expect(index.total).toBe(2);
    expect(index.sources['builtin:happier-community']).toMatchObject({ title: 'Happier Community' });

    const search = await store.search('workflow');
    expect(search.items.map(i => i.slug)).toContain('item-community-fresh-release-flow');

    // Offline / unreachable Community API falls back cleanly to static index
    const offlineStore = createStoreData(async (url) => {
      if (url === CATALOG_URL) throw new Error('network down');
      return Response.json({ total: 1, kinds: {}, sources: {}, items: [{ slug: 'item-app-0123456789abcdef0123', kind: 'app', title: 'Static App' }] });
    });
    const offlineIndex = await offlineStore.index();
    expect(offlineIndex.items).toHaveLength(1);
    expect(offlineIndex.items[0].title).toBe('Static App');
  });

  it('shares one fresh Community catalog read across concurrent kind searches', async () => {
    const calls = [];
    const liveSummary = {
      sourceId: 'builtin:happier-community',
      kind: 'workflow',
      itemId: 'fresh-search-flow',
      title: 'Fresh Search Flow',
      description: 'Published after the static search index',
      version: '1.0.0',
      updatedAt: Date.UTC(2026, 11, 9),
    };
    const store = createStoreData(async (url, init) => {
      calls.push({ url, cache: init?.cache });
      if (url === CATALOG_URL) return Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary: liveSummary }] });
      if (url === '/r11/data/store/index.json') return Response.json({ kinds: {} });
      throw new Error(`Unexpected Store request ${url}`);
    });

    const [workflows, themes] = await Promise.all([store.search('workflow'), store.search('theme')]);

    expect(workflows.items.map(item => item.slug)).toContain('item-community-fresh-search-flow');
    expect(themes.items).toEqual([]);
    expect(calls.filter(({ url }) => url === CATALOG_URL)).toEqual([{ url: CATALOG_URL, cache: 'no-cache' }]);
  });

  it('fetches exact live Community version payload and surfaces restricted refusals', async () => {
    const versionUrl = 'https://api.happier.dev/v1/community-index/listings/fresh-flow/versions/2';
    let restricted = false;
    const store = createStoreData(async (url) => {
      if (url === versionUrl) {
        if (restricted) return Response.json({ status: 'restricted', reason: 'Removed by moderation' }, { status: 403 });
        return Response.json({
          summary: { sourceId: 'builtin:happier-community', kind: 'workflow', itemId: 'fresh-flow', title: 'Fresh Flow', version: '2' },
          payload: {
            kind: 'workflow',
            version: '2',
            definition: {
              version: 1,
              inputs: [],
              defaults: {},
              blocks: [{
                kind: 'wait',
                id: 'ship',
                name: 'Approve release',
                document: { text: 'Ship?', references: [], attachments: [] },
              }],
            },
          },
          fetchedAt: 1,
        });
      }
      return new Response('not found', { status: 404 });
    });

    const loaded = await store.payload('item-community-fresh-flow', '2');
    expect(loaded).toMatchObject({ payload: { kind: 'workflow', version: '2' } });

    restricted = true;
    const refused = await store.payload('item-community-fresh-flow', '2');
    expect(refused).toEqual({ status: 'restricted', reason: 'Removed by moderation' });
  });
});

it('lists the current Community release in the kind and source page, and withdraws it after moderation', async () => {
    const catalogUrl = CATALOG_URL;
    const summary = { sourceId: 'builtin:happier-community', kind: 'workflow', itemId: 'starlight', title: 'Starlight', version: '2' };
    const installed = { sourceId: 'bundled-workflows', kind: 'workflow', itemId: 'sunrise', title: 'Sunrise', version: '1' };
    let restricted = false;
    const store = createStoreData(async url => {
        if (url === catalogUrl) return Response.json({ v: 1, kind: 'happier-catalog',
            items: restricted ? [] : [{ summary }] });
        if (url === '/r11/data/store/index.json') return Response.json({
            items: [installed], total: 1, pageSize: 1,
            kinds: { workflow: { count: 1, pages: 1, sources: [{ id: installed.sourceId, start: 0, count: 1 }] } },
            sources: { [installed.sourceId]: { kinds: { workflow: { count: 1 } } } },
        });
        if (url === '/r11/data/store/pages/workflow/1.json' || url === '/r11/data/store/search/workflow.json') {
            return Response.json({ items: [installed] });
        }
        throw new Error(`Unexpected Store request ${url}`);
    }, catalogUrl);

    const live = await store.index();
    expect(live.total).toBe(2);
    expect(live.kinds.workflow).toEqual({ count: 2, pages: 2, sources: [
        { id: installed.sourceId, start: 0, count: 1 }, { id: summary.sourceId, start: 1, count: 1 },
    ] });
    expect((await store.page('workflow', 1, live)).items.map(item => item.title)).toEqual(['Sunrise']);
    expect((await store.page('workflow', 2, live)).items.map(item => item.title)).toEqual(['Starlight']);

    restricted = true;
    const moderated = await store.index();
    expect(moderated.total).toBe(1);
    expect(moderated.kinds.workflow.sources).toEqual([{ id: installed.sourceId, start: 0, count: 1 }]);
    expect((await store.search('workflow')).items.map(item => item.title)).toEqual(['Sunrise']);
    expect((await store.page('workflow', 1, moderated)).items.map(item => item.title)).toEqual(['Sunrise']);
});
