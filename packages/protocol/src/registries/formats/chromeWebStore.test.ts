import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { chromeWebStoreRegistryAdapterV1, parseChromeWebStoreResultV1, parseChromeWebStoreSsrListingsV1 } from './chromeWebStore.js';
import { createRegistryHostV1 } from '../registryHostV1.js';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '../registryActionsV1.js';
import { RegistryItemV1Schema } from '../registryItemsV1.js';
import { BUILT_IN_REGISTRY_SOURCES_V1 } from '../registrySourcesV1.js';
import type { RegistryHttpV1 } from './registryFormatAdapterV1.js';

const source = { id: 'builtin:chrome-web-store', title: 'Chrome Web Store', format: 'chrome-web-store' as const,
  kinds: ['browserExtension' as const], url: 'https://chromewebstore.google.com', enabled: true, addedAt: 0 };
const id = 'a'.repeat(32);
const tuple = [id, 'https://icon.test/icon.png', 'Fixture extension', 4.5, 12, null, 'A useful extension', 'https://example.test', true, null, null,
  [['productivity', null]], null, null, JSON.stringify({ manifest_version: 3, version: '1.2.3', author: 'Fixture publisher', permissions: ['storage'], host_permissions: ['https://example.test/*'],
    content_scripts: [{ matches: ['https://scripts.test/*', 'https://example.test/*'] }] })];

describe('Chrome Web Store registry adapter', () => {
  const recordedSearch = readFileSync(new URL('./fixtures/chromeWebStoreSearch.txt', import.meta.url), 'utf8');
  const listingHttp = (pages: Readonly<Record<string, string>>): RegistryHttpV1 => ({
    async postForm() { return { ok: true, fetchedAt: 1, value: recordedSearch }; },
    async getText(url) { const value = pages[new URL(url).pathname]; return value === undefined ? { ok: false, status: { state: 'unreachable' } } : { ok: true, fetchedAt: 1, value }; },
    async getJson() { throw new Error('unexpected GET RPC'); },
    async getBytes() { throw new Error('unexpected download'); },
  });
  it('preserves every result in a recorded nested search response', async () => {
    const page = await chromeWebStoreRegistryAdapterV1.list({ http: listingHttp({}) }, { source, kind: 'browserExtension', query: 'ublock' });
    expect(page.status.state).toBe('ok');
    expect(page.items).toHaveLength(20);
    expect(new Set(page.items.map(item => item.itemId)).size).toBe(20);
    expect(page.items[0]).toMatchObject({ title: 'uBlock', installs: 1000000 });
    expect(page.discovery).toBeUndefined();
  });
  it('reads the built-in store through its daemon carrier on web where store CORS is unavailable', async () => {
    const builtIn = BUILT_IN_REGISTRY_SOURCES_V1.find(item => item.format === 'chrome-web-store')!;
    const unavailable = async (): Promise<never> => { throw new TypeError('Store has no browser CORS'); };
    const host = createRegistryHostV1({ host: 'web', readSources: async () => [builtIn],
      http: { getJson: unavailable, getText: unavailable, getBytes: unavailable, postForm: unavailable },
      daemonFetch: async request => {
        if (request.op !== 'list') throw new Error('unexpected request');
        return { op: 'list', page: await chromeWebStoreRegistryAdapterV1.list({ http: listingHttp({}) },
          { source: builtIn, kind: 'browserExtension', query: request.query }) };
      },
    });
    const result = await host.fetchRequest({ op: 'list', sourceId: builtIn.id, kind: 'browserExtension', query: 'ublock' });
    expect(result.op).toBe('list');
    if (result.op === 'list') {
      expect(result.page.status.state).toBe('ok');
      expect(result.page.items).toHaveLength(20);
    }
  });
  it('continues a recorded search with the upstream cursor and returns the next distinct page', async () => {
    const responses = ['chromeWebStoreSearchFirst.txt', 'chromeWebStoreSearchNext.txt'].map(name =>
      readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8'));
    const requests: unknown[] = [];
    const http: RegistryHttpV1 = {
      ...listingHttp({}),
      async postForm(_url, body) {
        const frames = JSON.parse(new URLSearchParams(body).get('f.req')!);
        requests.push(JSON.parse(frames[0][0][1]));
        return { ok: true, fetchedAt: 1, value: responses[requests.length - 1]! };
      },
    };
    const first = await chromeWebStoreRegistryAdapterV1.list({ http }, { source, kind: 'browserExtension', query: 'ublock' });
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await chromeWebStoreRegistryAdapterV1.list({ http }, { source, kind: 'browserExtension', query: 'ublock', cursor: first.nextCursor });
    expect(second.status.state).toBe('ok');
    expect(first.items).toHaveLength(20);
    expect(second.items).toHaveLength(20);
    expect(new Set([...first.items, ...second.items].map(item => item.itemId)).size).toBe(40);
    expect(requests[1]).toEqual([[null, [null, null, null, ['ublock', [20, first.nextCursor], null, null, null, null, 1]]]]);
  });
  it('projects home, collection and category membership from recorded listing pages', async () => {
    const paths = { '/': 'home', '/collection/by_google': 'by_google', '/category/extensions': 'extensions' };
    const pages = Object.fromEntries(Object.entries(paths).map(([path, name]) => [path, readFileSync(new URL('./fixtures/' + name + '.html', import.meta.url), 'utf8')]));
    // The optional navigation callback can change independently of the listing.
    pages['/category/extensions'] = pages['/category/extensions']!.replace(/(key: 'ds:0', hash: '1', data:)\[.*\](?=\}\);)/u, '$1[malformed]');
    const recorded = listingHttp(pages);
    const launched: string[] = [];
    const home = Promise.withResolvers<void>();
    const http: RegistryHttpV1 = { ...recorded, async getText(url, options) {
      const path = new URL(url).pathname;
      launched.push(path);
      if (path === '/') await home.promise;
      return recorded.getText(url, options);
    } };
    const opened = chromeWebStoreRegistryAdapterV1.list({ http }, { source, kind: 'browserExtension' });
    const launchedWhileHomeWasPending = [...launched];
    home.resolve();
    const page = await opened;
    expect(launchedWhileHomeWasPending).toEqual(Object.keys(paths));
    expect(page.status.state).toBe('ok');
    expect(page.discovery?.categories.map(category => category.id)).toEqual(['featured', 'collection-by-google', 'extensions']);
    for (const category of page.discovery!.categories) expect(category.items.length).toBeGreaterThan(1);
    expect(page.discovery!.categories[0]!.items).not.toEqual(page.discovery!.categories[1]!.items);
  });
  describe('deferred Store categories through registry Action and Machine RPC', () => {
    const fixture = (name: string) => readFileSync(new URL('./fixtures/' + name + '.html', import.meta.url), 'utf8');
    const shoppingPath = '/category/extensions/lifestyle/shopping';
    const collectionPath = '/collection/dark_mode';
    const setup = (shopping = fixture('chromeWebStoreCategoryShopping')) => {
      const builtIn = BUILT_IN_REGISTRY_SOURCES_V1.find(item => item.format === 'chrome-web-store')!;
      const sources = [...BUILT_IN_REGISTRY_SOURCES_V1];
      const recorded = listingHttp({
        '/': fixture('home') + fixture('chromeWebStoreDiscoverHome'),
        '/category/extensions': fixture('extensions') + fixture('chromeWebStoreDiscoverExtensions'),
        '/collection/by_google': fixture('by_google'),
        [shoppingPath]: shopping,
        [collectionPath]: fixture('chromeWebStoreCollectionDarkMode'),
      });
      const requests: string[] = [];
      const daemon = createRegistryHostV1({ host: 'node', readSources: async () => sources, http: {
        ...recorded,
        getText(url, options) {
          requests.push(new URL(url).pathname);
          return recorded.getText(url, options);
        },
      } });
      const unexpected = async (): Promise<never> => { throw new Error('Chrome listing should use the daemon'); };
      const host = createRegistryHostV1({ host: 'web', readSources: async () => sources,
        http: { getText: unexpected, getJson: unexpected, getBytes: unexpected },
        daemonFetch: request => daemon.fetchRequest(request),
      });
      const list = async (categoryId?: string) => REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list', {
        kind: 'browserExtension', sourceIds: [builtIn.id], ...(categoryId ? { categoryId } : {}),
      })).pages[0]!;
      return { list, requests, daemon };
    };

    it('announces Store names without opening their pages and lists the opened category', async () => {
      const { list, requests } = setup();
      const discovery = (await list()).discovery!;
      expect(requests).toEqual(['/', '/collection/by_google', '/category/extensions']);
      const categories = discovery.categories.filter(category => 'deferred' in category);
      expect(categories.map(category => category.title)).toEqual([
        'Shopping', 'Art & Design', 'Darken your browser', 'Weather & outdoor',
        'Workflow & Planning', 'Developer Tools', 'Well-being', 'Functionality & UI', 'Privacy & Security',
      ]);
      const shopping = categories.find(category => category.title === 'Shopping')!;
      expect(shopping).toMatchObject({ deferred: true, items: [] });
      const page = await list(shopping.id);
      expect(page.status.state).toBe('ok');
      expect(page.items.map(item => item.title)).toEqual(['Keepa - Amazon Price Tracker']);
      expect(requests.filter(path => path === shoppingPath || path === collectionPath)).toEqual([shoppingPath]);
    });

    it('isolates malformed pages and keeps a sibling collection available', async () => {
      const { list } = setup('<html>changed layout</html>');
      const categories = (await list()).discovery!.categories;
      const shopping = categories.find(category => category.title === 'Shopping')!;
      const collection = categories.find(category => category.title === 'Darken your browser')!;
      expect((await list(shopping.id)).status).toEqual({ state: 'invalid_source' });
      expect((await list(collection.id)).items.length).toBeGreaterThan(0);
      expect((await list()).discovery?.categories).toEqual(categories);
    });

    it('refuses unannounced Chrome category IDs and category requests to other formats', async () => {
      const { list, requests, daemon } = setup();
      expect((await list('category-lifestyle.unannounced')).status).toEqual({ state: 'invalid_source' });
      expect((await list('https://example.test/collection/foreign')).status).toEqual({ state: 'invalid_source' });
      expect(requests.every(path => ['/', '/category/extensions'].includes(path))).toBe(true);
      const other = BUILT_IN_REGISTRY_SOURCES_V1.find(item => item.format === 'mcp-registry')!;
      expect(await daemon.fetchRequest({ op: 'list', sourceId: other.id, kind: 'mcpServer', categoryId: 'collection-dark_mode' }))
        .toEqual({ op: 'error', status: { state: 'invalid_source' } });
    });
  });

  it('surfaces a failed browse page instead of presenting an empty successful catalog', async () => {
    const page = await chromeWebStoreRegistryAdapterV1.list({ http: listingHttp({}) }, { source, kind: 'browserExtension' });
    expect(page.status.state).toBe('unreachable');
  });

  it('parses the store tuple into a browser extension source and manifest metadata', () => {
    expect(parseChromeWebStoreResultV1([tuple])).toMatchObject({ extensionId: id, title: 'Fixture extension', version: '1.2.3', permissions: ['storage'] });
  });
  it.each(['home', 'by_google', 'extensions'] as const)('parses recorded %s SSR listing callbacks', (name) => {
    const listings = parseChromeWebStoreSsrListingsV1(readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8'));
    expect(listings.length).toBeGreaterThan(0);
    expect(listings.every(item => /^[a-p]{32}$/u.test(item.extensionId))).toBe(true);
  });
  it.each([
    ['organization', 'Dark Reader Ltd', null],
    ['individual', 'Raymond Hill (gorhill)', ['Raymond Hill (gorhill)', null, null]],
  ] as const)('projects the Store %s publisher rather than the manifest author', async (_kind, expected, individual) => {
    // Current xY2Ddd detail and rendered Store publisher/Offered-by labels, captured 2026-11-12.
    const detail = JSON.parse(readFileSync(new URL('./fixtures/chromeWebStoreDarkReaderDetail.json', import.meta.url), 'utf8')).response;
    if (individual) detail[10] = [...Array(5).fill(null), ...individual];
    const http: RegistryHttpV1 = { ...listingHttp({}),
      async postForm() { return { ok: true, fetchedAt: 1, value: `)]}'\n${JSON.stringify(['wrb.fr', 'xY2Ddd', JSON.stringify(detail)])}` }; },
    };
    const item = await chromeWebStoreRegistryAdapterV1.read({ http }, { source, kind: 'browserExtension', itemId: 'eimadpbcbfnmbkopoojfekhnkhdbieeh' });
    expect(RegistryItemV1Schema.parse(item).summary.publisher?.name).toBe(expected);
  });
  it('checks two installed extensions in one upstream request and matches the response by extension ID', async () => {
    const currentId = 'c'.repeat(32);
    const previous = { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } as const;
    const updated = { kind: 'content', digest: `sha256:${'b'.repeat(64)}` } as const;
    const requests: string[][] = [];
    const http: RegistryHttpV1 = {
      ...listingHttp({}),
      async getText(url) {
        const requested = new URL(url).searchParams.getAll('x').map(data => new URLSearchParams(data).get('id')!);
        requests.push(requested);
        const apps = [...requested].reverse().map(extensionId => {
          const receipt = extensionId === currentId ? '<updatecheck status="noupdate"/>'
            : `<updatecheck status="ok" hash_sha256="${updated.digest.slice(7)}"/>`;
          return `<app appid="${extensionId}" status="ok">${receipt}</app>`;
        });
        return { ok: true, fetchedAt: 1, value: `<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">${apps.join('')}</gupdate>` };
      },
    };
    const installed = [id, currentId].map(itemId => ({
      itemId, sourceId: source.id, sourceUrl: source.url, format: source.format, ref: previous, importedAt: 0,
    }));
    const result = await chromeWebStoreRegistryAdapterV1.latest({ http }, installed, { source });
    expect(result.get(id)).toEqual(updated);
    expect(result.get(currentId)).toEqual(previous);
    expect(requests).toEqual([[id, currentId]]);
  });

  it('does not apply an update receipt for an unrequested extension', async () => {
    const http: RegistryHttpV1 = {
      ...listingHttp({}),
      async getText() {
        return { ok: true, fetchedAt: 1, value: `<gupdate><app appid="${'b'.repeat(32)}" status="ok"><updatecheck status="ok" hash_sha256="${'c'.repeat(64)}"/></app></gupdate>` };
      },
    };
    await expect(chromeWebStoreRegistryAdapterV1.latest({ http }, [{
      itemId: id, sourceId: source.id, sourceUrl: source.url, format: source.format,
      ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` }, importedAt: 0,
    }], { source })).rejects.toMatchObject({ status: { state: 'invalid_source' } });
  });

  it('splits a large selection at the Chrome updater URL limit', async () => {
    const itemIds = Array.from({ length: 60 }, (_, index) =>
      'a'.repeat(30) + String.fromCharCode(97 + Math.floor(index / 16), 97 + index % 16));
    const ref = { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } as const;
    const requests: string[] = [];
    const http: RegistryHttpV1 = {
      ...listingHttp({}),
      async getText(url) {
        requests.push(url);
        const apps = new URL(url).searchParams.getAll('x').map(data => {
          const appId = new URLSearchParams(data).get('id');
          return `<app appid="${appId}" status="ok"><updatecheck status="noupdate"/></app>`;
        });
        return { ok: true, fetchedAt: 1, value: `<gupdate>${apps.join('')}</gupdate>` };
      },
    };
    const installed = itemIds.map(itemId => ({
      itemId, sourceId: source.id, sourceUrl: source.url, format: source.format, ref, importedAt: 0,
    }));
    expect(await chromeWebStoreRegistryAdapterV1.latest({ http }, installed, { source }))
      .toEqual(new Map(itemIds.map(itemId => [itemId, ref])));
    expect(requests).toHaveLength(2);
    expect(requests.every(url => url.length <= 2_000)).toBe(true);
  });

  it('searches through the private batchexecute owner and reads detail', async () => {
    const requests: string[] = [];
    const bodies: string[] = [];
    const http: RegistryHttpV1 = {
      async getText(url) { requests.push(url); if (url.includes('clients2.google.com')) return { ok: true, fetchedAt: 2, value: `<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="${id}" status="ok"><updatecheck version="1.2.3" hash_sha256="${'b'.repeat(64)}" status="ok" codebase="https://example.test/x.crx" /></app></gupdate>` }; return { ok: false, status: { state: 'unreachable' } }; },
      async postForm(url, body) { requests.push(url); bodies.push(body); if (url.includes('batchexecute')) return { ok: true, fetchedAt: 1, value: `)]}'\n${JSON.stringify(['wrb.fr', 'zTyKYc', JSON.stringify([tuple])])}` }; return { ok: false, status: { state: 'unreachable' } }; },
      async getJson(url) { requests.push(url); return { ok: true, fetchedAt: 1, value: url.includes('xY2Ddd') ? [tuple] : [[tuple]] }; },
      async getBytes() { return { ok: false, status: { state: 'unreachable' } }; },
    };
    const page = await chromeWebStoreRegistryAdapterV1.list({ http }, { source, kind: 'browserExtension', query: 'fixture', cursor: null });
    expect(page.items[0]).toMatchObject({ itemId: id, title: 'Fixture extension', version: '1.2.3' });
    const item = await chromeWebStoreRegistryAdapterV1.read({ http }, { source, kind: 'browserExtension', itemId: id });
    expect(RegistryItemV1Schema.parse(item).payload).toMatchObject({ kind: 'browserExtension', extension: { extensionId: id },
      listing: { version: '1.2.3', permissions: ['storage'], hostPermissions: ['https://example.test/*', 'https://scripts.test/*'] } });
    expect(item.summary.publisher).toEqual({ name: 'Fixture publisher' });
    const latest = await chromeWebStoreRegistryAdapterV1.latest({ http }, [{ sourceId: source.id, sourceUrl: source.url, format: source.format, itemId: id, ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` }, importedAt: 0 }], { source });
    expect(latest.get(id)).toEqual({ kind: 'content', digest: `sha256:${'b'.repeat(64)}` });
    expect(requests.some(value => value.includes('batchexecute'))).toBe(true);
    expect(requests.some(value => value.includes('f.req='))).toBe(false);
    expect(bodies.some(value => value.startsWith('f.req='))).toBe(true);
    expect(page.discovery).toBeUndefined();
  });
});
