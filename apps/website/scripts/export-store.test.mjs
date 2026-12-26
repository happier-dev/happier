import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HAPPIER_COMMUNITY_SOURCE_ID, HAPPIER_PICKS_SOURCE_ID } from '@happier-dev/protocol/registries';
import { createStoreData } from '../src/r11/storeData.js';

const mcpId = 'builtin:mcp-registry';
const appId = 'builtin:compose-catalog';
const skillsId = 'builtin:skills-sh';
const vendorId = 'builtin:claude-plugins';
const chromeId = 'builtin:chrome-web-store';
const published = (name, title = name, updatedAt = '2026-11-01') => ({
  server: { name, title, version: '1.0.0', description: 'Description from the registry',
    remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/mcp',
      headers: [{ name: 'Authorization', isRequired: true, isSecret: true }] }] },
  _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', updatedAt } },
});

test('keeps moderated Community listings out of the static export', async () => {
  const root = await mkdtemp(join(tmpdir(), 'website-store-community-'));
  try {
    const { exportStore } = await import('./export-store.mjs');
    const editorialFile = join(root, 'catalog.source.json');
    await writeFile(editorialFile, JSON.stringify({ discovery: { items: [], categories: [], jobs: [] } }));
    const summary = { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, kind: 'workflow', itemId: 'starlight', title: 'Starlight', version: '2' };
    const { files, manifest } = await exportStore({
      output: join(root, 'store'), editorialFile, sourceIds: [HAPPIER_COMMUNITY_SOURCE_ID],
      http: { getJson: async () => success({ v: 1, kind: 'happier-catalog', items: [{ summary }] }) },
    });
    assert.equal(manifest[HAPPIER_COMMUNITY_SOURCE_ID], undefined);
    assert.equal(JSON.parse(files.get('index.json')).total, 0);
    assert.equal(files.has('details/workflow/1.json'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('exports the published native plugin contents separately from import metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'website-store-native-'));
  try {
    const { exportStore } = await import('./export-store.mjs');
    const editorialFile = join(root, 'catalog.source.json');
    await writeFile(editorialFile, JSON.stringify({ discovery: { items: [], categories: [], jobs: [] } }));
    const summary = {
      contributions: ['agents', 'skills', 'mcpServers'],
      executableRealms: ['daemon'], requiredHostAccess: [], optionalHostAccess: [],
    };
    const distribution = {
      kind: 'npm', registryOrigin: 'https://registry.npmjs.org', packageName: '@acme/plugin', version: '1.0.0',
      integrity: `sha512-${Buffer.alloc(64, 1).toString('base64')}`,
    };
    const entry = {
      pluginId: 'acme.plugin', publisher: { id: 'acme', displayName: 'Acme' },
      display: { title: 'Acme plugin', description: 'Example native plugin' }, distribution,
      manifestDigest: `sha256:${'a'.repeat(64)}`, compatibility: { platforms: ['linux'] },
      summary, review: { status: 'approved', reviewedAt: '2026-11-30T00:00:00Z' },
      categories: [], media: [], updatePolicy: 'allowed', links: {},
    };
    const { files } = await exportStore({
      output: join(root, 'store'), editorialFile, sourceIds: [HAPPIER_PICKS_SOURCE_ID],
      http: { getJson: async sourceUrl => {
        assert.equal(sourceUrl, 'https://marketplace.happier.dev/catalog.json');
        return success({
          source: { id: HAPPIER_PICKS_SOURCE_ID, title: 'Happier catalog', sourceUrl, kind: 'curated' },
          freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [entry], diagnostics: [],
        });
      } },
    });
    const { items } = JSON.parse(files.get('details/plugin/1.json'));
    assert.equal(Object.keys(items).length, 1, 'the Agent browse projection shares the native plugin identity');
    const [plugin] = Object.values(items);
    assert.deepEqual(plugin.pluginOrigin, { kind: 'happier', sourceId: HAPPIER_PICKS_SOURCE_ID });
    assert.deepEqual(plugin.pluginContents, summary);
    assert.deepEqual(plugin.installLocator, distribution);
    const { kinds } = JSON.parse(files.get('index.json'));
    assert.equal(kinds.plugin.installableTotal, 1);
    assert.equal(kinds.agent.installableTotal, 1, 'an Agent can also be added through the plugin');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
const success = value => ({ ok: true, value, fetchedAt: 7 });

test('exports canonical rows, bounds MCP breadth, and keeps last good rows across a failed refresh', async () => {
  const root = await mkdtemp(join(tmpdir(), 'website-store-'));
  const output = join(root, 'store');
  const editorialFile = join(root, 'catalog.source.json');
  const read = path => readFile(join(output, path), 'utf8').then(JSON.parse);
  try {
    const { exportStore } = await import('./export-store.mjs');
    const reference = (kind, sourceId, itemId) => ({ type: 'registryItem', kind, sourceId, itemId });
    await writeFile(editorialFile, JSON.stringify({ discovery: {
      items: [
        { id: 'monitoring', title: 'Editorial title', description: 'Monitor availability.', reference: reference('app', appId, 'uptime-kuma') },
        { id: 'featured-mcp', title: 'Editorial MCP', reference: reference('mcpServer', mcpId, 'io.example/editorial') },
      ],
      featured: [
        { item: 'monitoring', capability: 'Deployments', href: '/features/deployments', reason: 'Monitoring' },
        { item: 'featured-mcp', capability: 'Browser preview', href: '/features/browser', reason: 'Browse' },
      ],
      categories: [],
      jobs: [{ id: 'monitoring', title: 'Monitor', description: 'Monitor availability.', glyph: 'stGauge',
        groups: [{ title: 'Tools', items: ['monitoring', 'featured-mcp'] }] }],
    } }));
    let failing = false;
    let browseCalls = 0;
    const http = {
      getJson: async url => {
        const target = new URL(url);
        if (target.pathname.includes('/git/trees/')) return success({ sha: 'a'.repeat(40), tree: [
          { path: 'demo', type: 'tree', mode: '040000', sha: 'b'.repeat(40) },
          { path: 'demo/SKILL.md', type: 'blob', mode: '100644', sha: 'c'.repeat(40), size: 34 },
        ] });
        if (target.hostname === 'api.github.com') return success({ sha: 'a'.repeat(40) });
        if (target.pathname.endsWith('/service-templates.json')) return success({
          'uptime-kuma': { name: failing ? 'New source title' : 'Source title', slogan: 'Upstream description' },
        });
        if (target.pathname.endsWith('/marketplace.json')) return success({ plugins: [
          { name: 'with-contents', source: './plugins/example', skills: ['skills/a'], commands: ['commands/b'],
            agents: ['agents/c'], hooks: { Stop: [] }, mcpServers: { docs: {} } },
          { name: 'with-no-locator', source: { source: 'unsupported' } },
        ] });
        assert.equal(target.hostname, 'registry.modelcontextprotocol.io');
        if (failing) return { ok: false, status: { state: 'unreachable' } };
        if (target.pathname.includes('/versions/')) {
          const name = decodeURIComponent(target.pathname.split('/').at(-3));
          return success(published(name));
        }
        const search = target.searchParams.get('search');
        if (search) return success({ servers: [published(search)], metadata: { count: 1 } });
        browseCalls++;
        if (target.searchParams.get('cursor') === 'more') {
          const unpinned = published('io.example/unpinned');
          unpinned.server.remotes = [];
          unpinned.server.packages = [{ registryType: 'npm', identifier: 'mcp-package', transport: { type: 'stdio' } }];
          return success({ servers: [published('io.example/editorial'), unpinned], metadata: { count: 2 } });
        }
        const servers = Array.from({ length: 100 }, (_, i) => published(
          `io.example/item-${i}`, `Item ${i}`, i === 99 ? '2026-11-30' : undefined,
        ));
        return success({ servers, metadata: { count: 100, nextCursor: 'more' } });
      },
      getText: async url => {
        const target = new URL(url);
        if (target.hostname === 'skills.sh') return success('<a href="/">All Time (1,560,677)</a><a href="/acme/skills/demo">Demo</a>');
        if (target.hostname === 'chromewebstore.google.com') {
          const tuple = ['a'.repeat(32), null, 'Test extension', null, null, null, 'A listing',
            JSON.stringify({ version: '1.0.0', permissions: ['tabs'], host_permissions: ['https://example.com/*'] })];
          return success(`AF_initDataCallback({key: 'ds:1', hash: 'fixture', data:${JSON.stringify([tuple])}});`);
        }
        if (target.pathname.endsWith('/compose/uptime-kuma.yaml')) return success('services:\n  uptime-kuma:\n    image: louislam/uptime-kuma:2.1.0\n');
        if (target.pathname.endsWith('/demo/SKILL.md')) return success('---\nname: demo\n---\nDemo instructions.');
        throw new Error(`Unexpected GET ${url}`);
      },
      getBytes: async url => { throw new Error(`Unexpected GET ${url}`); },
    };
    const options = { output, editorialFile, sourceIds: [appId, mcpId, skillsId, vendorId, chromeId], http };
    await exportStore(options);
    const first = await read('index.json');
    const files = await readdir(output, { recursive: true, withFileTypes: true });
    const detailFiles = files.filter(file => file.isFile() && file.parentPath.startsWith(join(output, 'details')));
    const pageCount = Object.values(first.kinds).reduce((sum, kind) => sum + kind.pages, 0);
    assert.ok(first.total > pageCount);
    assert.equal(detailFiles.length, pageCount, 'one detail file per listing page');
    const apps = await read('pages/app/1.json');
    const mcp = await read('pages/mcpServer/1.json');
    // The Featured tour keeps its order, capability and caption, and its rows ship in the first view.
    assert.deepEqual(first.featured.map(({ title, capability, href, reason }) => [title, capability, href, reason]),
      [['Editorial title', 'Deployments', '/features/deployments', 'Monitoring'], ['Editorial MCP', 'Browser preview', '/features/browser', 'Browse']]);
    assert.ok(first.featured.every(stop => first.items.some(row => row.slug === stop.slug)));
    const featured = first.items.find(row => row.slug === first.featured[0].slug);
    // Each kind says which sources fill it and where their contiguous rows start, so a source can be paged alone.
    assert.deepEqual(first.kinds.app.sources, [{ id: appId, start: 0, count: first.kinds.app.count }]);
    assert.deepEqual(first.kinds.mcpServer.sources, [{ id: mcpId, start: 0, count: 100 }]);
    assert.equal(featured.title, 'Source title');
    assert.equal(first.discoveryCopy[featured.slug], 'Monitor availability.');
    assert.equal(first.jobs[0].groups[0].items[0], featured.slug);
    assert.equal(apps.items[0].sourceId, appId);
    assert.equal(first.version, 2);
    assert.equal(files.filter(file => file.isFile() && file.name.endsWith('.json')).length,
      3 + 2 * pageCount + 2 * Object.keys(first.kinds).length);
    const { items: shelf } = await read('shelf.json');
    assert.ok(shelf.some(item => item.slug === featured.slug));

    const chunks = [];
    for (const [kind, { pages }] of Object.entries(first.kinds)) {
      const locations = await read(`locations/${kind}.json`);
      for (let page = 1; page <= pages; page++) {
        const { items: rows } = await read(`pages/${kind}/${page}.json`);
        const { items } = await read(`details/${kind}/${page}.json`);
        assert.deepEqual(Object.keys(items), rows.map(row => row.slug));
        for (const row of rows) {
          assert.equal(locations[row.slug], page);
          assert.equal(items[row.slug].itemId, row.itemId);
        }
        chunks.push(items);
      }
    }
    assert.equal(mcp.items[0].itemId, 'io.example/editorial');
    assert.equal(mcp.items[1].title, 'Item 99');
    assert.equal(first.sources[mcpId].kinds.mcpServer.count, 100);
    assert.equal(first.sources[mcpId].kinds.mcpServer.bound.max, 100);
    assert.deepEqual(
      [first.sources[mcpId].kinds.mcpServer.upstreamTotal, first.sources[mcpId].kinds.mcpServer.upstreamTotalKind],
      [102, 'exact'],
    );
    assert.deepEqual(
      [first.sources[skillsId].kinds.skill.upstreamTotal, first.sources[skillsId].kinds.skill.upstreamTotalKind],
      [1560677, 'source-reported'],
    );
    assert.equal(first.kinds.mcpServer.installableTotal, 101, 'counts compatible entries beyond the bounded website slice');
    assert.equal(first.kinds.plugin.installableTotal, 1, 'vendor entries without a locator cannot install');
    assert.equal(first.sources[chromeId].kinds.browserExtension.upstreamTotal, undefined);
    const extension = Object.values((await read('details/browserExtension/1.json')).items)[0];
    assert.deepEqual(extension.browserExtensionListing, {
      version: '1.0.0', permissions: ['tabs'], hostPermissions: ['https://example.com/*'],
    });
    const plugins = await read('details/plugin/1.json');
    const vendor = Object.values(plugins.items).find(item => item.itemId === 'with-contents');
    assert.deepEqual(vendor.pluginOrigin, { kind: 'imported', sourceId: vendorId });
    assert.deepEqual(vendor.vendorPlugin.contentCounts, { skills: 1, commands: 1, agents: 1, mcpServers: 1 });
    assert.deepEqual(vendor.vendorPlugin.notImported, { hooks: 1 });
    const skill = Object.values((await read('details/skill/1.json')).items)[0];
    assert.equal(skill.skillDetails.ref.commit, 'a'.repeat(40));
    assert.equal(skill.skillDetails.fileCount, 1);
    assert.equal(first.kinds.skill.knownInstallable, 1);
    assert.equal(browseCalls, 2);
    assert.ok(first.items.length < first.total);

    const requests = [];
    const data = createStoreData(async url => {
      const path = url.replace('/r11/data/store/', '');
      requests.push(path);
      return { ok: true, json: () => read(path) };
    });
    assert.equal((await data.index()).total, first.total);
    assert.deepEqual(requests, ['index.json']);
    await Promise.all([data.page('app', 1), data.page('app', 1)]);
    const app = await data.detail(featured.slug);
    assert.equal(app.title, featured.title);
    assert.equal(app.appDetails.releaseVersion, '2.1.0');
    assert.deepEqual(app.appDetails.services, ['uptime-kuma']);
    assert.deepEqual(app.ref, { type: 'registryItem', kind: 'app', sourceId: appId, itemId: 'uptime-kuma' });
    assert.deepEqual(await data.detail('item-app-uptime-kuma'), app);
    assert.deepEqual(requests, ['index.json', 'pages/app/1.json', 'locations/app.json', 'details/app/1.json', 'legacy.json']);

    const [firstMcp, secondMcp] = await Promise.all(mcp.items.slice(0, 2).map(row => data.detail(row.slug)));
    assert.deepEqual([firstMcp.itemId, secondMcp.itemId], mcp.items.slice(0, 2).map(row => row.itemId));
    assert.equal(firstMcp.mcpDetails.remoteHost, 'mcp.example.com');
    assert.deepEqual(firstMcp.mcpDetails.fields, [
      { key: 'Authorization', presentation: 'header', required: true, secret: true },
    ]);
    const laterMcp = (await read('pages/mcpServer/2.json')).items[0];
    assert.equal((await data.detail(laterMcp.slug)).itemId, laterMcp.itemId);
    assert.equal(await data.detail('item-mcpServer-00000000000000000000'), null);
    assert.deepEqual(requests.slice(5), ['locations/mcpServer.json', 'details/mcpServer/1.json', 'details/mcpServer/2.json']);

    failing = true;
    await exportStore(options);
    const refreshed = await read('index.json');
    assert.equal((await read('pages/app/1.json')).items[0].title, 'New source title');
    assert.deepEqual(await read('pages/mcpServer/1.json'), mcp);
    assert.deepEqual(await data.detail(laterMcp.slug), (await read('details/mcpServer/2.json')).items[laterMcp.slug]);
    assert.equal(refreshed.sources[mcpId].lastGoodAt, first.sources[mcpId].lastGoodAt);
    assert.equal(refreshed.sources[mcpId].error, 'unreachable');

    // A refresh worker may download a version 1 artifact on its first run after upgrade.
    await writeFile(join(output, 'index.json'), JSON.stringify({ ...first, version: 1 }));
    for (const kind of Object.keys(first.kinds)) {
      await rm(join(output, 'details', kind), { recursive: true });
    }
    for (const chunk of chunks) {
      await Promise.all(Object.entries(chunk).map(([slug, item]) =>
        writeFile(join(output, 'details', `${slug}.json`), JSON.stringify(item))));
    }
    await exportStore(options);
    assert.deepEqual(await read('pages/mcpServer/1.json'), mcp);
    assert.deepEqual((await read('details/mcpServer/1.json')).items[firstMcp.slug], firstMcp);
    const upgradedFiles = await readdir(output, { recursive: true, withFileTypes: true });
    assert.equal(upgradedFiles.filter(file => file.isFile() && file.parentPath.startsWith(join(output, 'details'))).length,
      pageCount, 'legacy detail files are pruned');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
