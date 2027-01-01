import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { act, createDeferred, createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRegistryPluginCatalogFixture } from '@/dev/testkit/fixtures/registryPluginCatalog';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';
import type { StoreSearchState } from './StoreSearch';

installPromptRegistriesCommonModuleMocks({ storage: original => original() });
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const { createPlainPromptLibraryCatalogHomeFixture } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { storage } = await import('@/sync/domains/state/storage');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { CompactSearchField } = await import('@/components/ui/forms/CompactSearchField');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { View } = await import('react-native');
const { StoreSearch } = await import('./StoreSearch');
const { storeEditorialGroupKey } = await import('./catalog/storeColumnAdapter');

it('binds native Software job and category membership by exact choice rather than title', async () => {
    const { MarketplaceCatalogDiscoveryV1Schema } = await import('@happier-dev/protocol/marketplace');
    const { storeRowFacts } = await import('./catalog/storeColumnAdapter');
    const { softwareSummary } = await import('./catalog/storeSoftware');
    const value = { kind: 'toolchain', adapterId: 'mise', tool: 'python' } as const;
    const discovery = MarketplaceCatalogDiscoveryV1Schema.parse({
        items: [{ id: 'python', title: 'Python', reference: { type: 'software', value } }],
        categories: [{ id: 'development', title: 'Development', items: ['python'] }],
        jobs: [{ id: 'develop', title: 'Develop', description: 'Development tools', glyph: 'fcCode',
            groups: [{ title: 'Runtime', items: ['python'] }] }],
    });
    const rows = [value, { ...value, tool: 'node' as const }].map(choice => ({
        kind: 'software' as const, key: choice.tool, summary: softwareSummary({ value: choice, label: 'Same title' }),
    }));
    const facts = storeRowFacts(rows, [{ sourceId: 'curated', discovery }], true);
    expect(facts[0]?.fields).toMatchObject({ category: [storeEditorialGroupKey('curated', 'development')],
        job: [storeEditorialGroupKey('curated', 'develop')] });
    expect(facts[1]?.fields).toMatchObject({ category: [], job: [] });
});

it('names a category filter as the Store does, and keeps a publisher’s own words', async () => {
    const { t } = await import('@/text');
    const { useStoreFilterFieldsForSources } = await import('./catalog/useStoreFilterFields');
    const hook = await renderHook(() => useStoreFilterFieldsForSources([], []));
    const label = hook.getCurrent().category.valueLabel;
    expect(label('Design template')).toBe(t('capabilities.store.kinds.designTemplate.title'));
    expect(label('editorial-systems')).toBe('editorial-systems');
    await hook.unmount();
});

it('filters by the admitted verification fact rather than creator name or listing text', async () => {
    const { storeRowFacts, storeColumnAdapter } = await import('./catalog/storeColumnAdapter');
    const { storeKinds } = await import('./catalog/storeKinds');
    const { compileEntityListFilterV1 } = await import('@happier-dev/protocol/collections/filter/entityListFilterV1');
    const { RegistryItemSummaryV1Schema } = await import('@happier-dev/protocol/registries');
    const items = [
        { kind: 'asset' as const, sourceId: 'community', itemId: 'checked', title: 'Kit', publisher: { name: 'Ana', verification: 'happier-reviewed' as const } },
        { kind: 'asset' as const, sourceId: 'community', itemId: 'plain', title: 'Verified kit', publisher: { name: 'Verified' } },
        { kind: 'asset' as const, sourceId: 'community', itemId: 'missing', title: 'Kit' },
    ];
    const rows = items.map(item => ({ kind: 'asset' as const, key: item.itemId, summary: storeKinds.asset.summary(RegistryItemSummaryV1Schema.parse(item)) }));
    const matches = compileEntityListFilterV1(storeColumnAdapter.registry, { verified: { include: ['verified'], exclude: [] } });
    expect(storeRowFacts(rows, [], true).filter(fact => matches(fact) === 'match').map(fact => fact.key)).toEqual(['checked']);
});

const fields = Object.fromEntries(['kind', 'source', 'category', 'job', 'verified'].map(id =>
    [id, { label: id, icon: 'list' as const, valueLabel: (value: string) => value }])) as React.ComponentProps<typeof StoreSearch>['fields'];

it.each(['Themes', 'Store search'])('shows completed Open VSX rows on %s while Community is pending', async surface => {
    const { BUILT_IN_REGISTRY_SOURCES_V1 } = await import('@happier-dev/protocol/registries');
    const { APP_HAPPIER_COMMUNITY_SOURCE: community } = await import('@/registries/appRegistrySources');
    const { StoreThemeKind } = await import('./StoreKindScreen');
    const { storeThemeSummary } = await import('./catalog/storeThemes');
    const openVsx = BUILT_IN_REGISTRY_SOURCES_V1.find(source => source.format === 'open-vsx')!;
    const openVsxUrl = new URL(openVsx.url);
    const held = createDeferred<Response>();
    const missingCommunity = () => Response.json({ error: 'not_found' }, { status: 404 });
    let communityRequests = 0;
    let openVsxRequests = 0;
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://store-pending-source.test', {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] },
    }, 'updated', { handleExternalRequest: async url => {
        if (url === community.url) {
            communityRequests += 1;
            return held.promise;
        }
        const target = new URL(url);
        if (target.origin !== openVsxUrl.origin || target.pathname !== `${openVsxUrl.pathname}/-/search`) return null;
        openVsxRequests += 1;
        return Response.json({ offset: 0, totalSize: 1, extensions: [{
            namespace: 'publisher', name: 'palette', version: '1.0.0', displayName: 'Palette',
        }] });
    } });
    onTestFinished(async () => {
        held.resolve(missingCommunity());
        await standardCleanup();
        await fixture.dispose();
    });

    const sourceIds = [community.id, openVsx.id];
    const query = surface === 'Themes' ? '' : 'Palette';
    let current!: { titles: readonly string[]; loading: boolean };
    const screen = await renderScreen(surface === 'Themes'
        ? <StoreThemeKind input={{ query, sourceIds }} demand={{ presented: true }}>
            {list => { current = { titles: list.items.map(item => storeThemeSummary(item).title), loading: list.loading }; return null; }}
        </StoreThemeKind>
        : <StoreSearch kind="theme" initialQuery={query} demand={{ presented: true }} sourceIds={sourceIds} fields={fields}>
            {state => {
                current = { titles: state.rows.flatMap(row => {
                    const projection = state.projections.get(row);
                    return projection ? [projection.summary.title] : [];
                }), loading: state.lists.theme?.loading === true };
                return null;
            }}
        </StoreSearch>);
    await waitForHomeGovernance(() => {
        expect(communityRequests).toBe(1);
        expect(openVsxRequests).toBe(1);
    });
    let healthyTitles: readonly string[] = [];
    // The control consumes the same Open VSX read and proves its page has already been decoded and projected.
    const control = await renderScreen(<StoreThemeKind input={{ query, sourceIds: [openVsx.id] }} demand={{ presented: true }}>
        {list => { healthyTitles = list.items.map(item => storeThemeSummary(item).title); return null; }}
    </StoreThemeKind>);
    await waitForHomeGovernance(() => expect(healthyTitles).toEqual(['Palette']));
    const whileCommunityPending = current;
    await act(async () => held.resolve(missingCommunity()));
    await waitForHomeGovernance(() => expect(current).toEqual({ titles: ['Palette'], loading: false }));
    expect({ openVsxRequests, communityRequests }).toEqual({ openVsxRequests: 1, communityRequests: 1 });
    await control.unmount();
    await screen.unmount();
    expect(whileCommunityPending).toEqual({ titles: ['Palette'], loading: true });
});

it.each(['one source', 'two sources'])('retires superseded Open VSX searches with %s and renders only the newest Store query', async mode => {
    const parallel = mode === 'two sources';
    const siblingId = 'held-theme-source';
    const siblingQueries: (string | null)[] = [];
    const serverUrl = parallel ? 'https://store-theme-parallel-demand.test' : 'https://store-theme-demand.test';
    const sourceId = 'theme-source';
    const requests: string[] = [];
    const retired = createDeferred<Response>();
    let supersededSignal: AbortSignal | null | undefined;
    const result = (name: string) => Response.json({ offset: 0, totalSize: 1, extensions: [{
        namespace: 'publisher', name, version: '1.0.0', displayName: `Palette ${name}`,
    }] });
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{
            id: sourceId, title: 'Theme source', url: `${serverUrl}/api`, kinds: ['theme'],
            format: 'open-vsx', enabled: true, addedAt: 1,
        }, ...(parallel ? [{
            id: siblingId, title: 'Held theme source', url: `${serverUrl}/held`, kinds: ['theme' as const],
            format: 'open-vsx' as const, enabled: true, addedAt: 2,
        }] : [])] },
    }, 'updated', { handleRequest: async (path, init) => {
        if (path.startsWith('/held/-/search')) {
            const query = new URL(path, serverUrl).searchParams.get('query');
            siblingQueries.push(query);
            if (query === 'P') {
                supersededSignal = init?.signal;
                return retired.promise;
            }
            return Response.json({ offset: 0, totalSize: 0, extensions: [] });
        }
        if (!path.startsWith('/api/')) return null;
        requests.push(path);
        if (!path.startsWith('/api/-/search')) return new Response(null, { status: 404 });
        const query = new URL(path, serverUrl).searchParams.get('query');
        if (query === 'P' && !parallel) {
            supersededSignal = init?.signal;
            return retired.promise;
        }
        if (query) return result(query === 'Palette' ? 'current' : 'intermediate');
        return Response.json({ offset: 0, totalSize: 32, extensions: Array.from({ length: 32 }, (_, index) => ({
            namespace: 'publisher', name: `palette${index}`, version: '1.0.0', displayName: `Palette ${index}`,
        })) });
    } });
    onTestFinished(async () => {
        retired.resolve(result('retired'));
        await standardCleanup();
        await fixture.dispose();
    });
    let current!: StoreSearchState;
    const screen = await renderScreen(<StoreSearch kind="theme" demand={{ presented: true }} sourceIds={parallel ? [sourceId, siblingId] : [sourceId]}
        fields={fields}>{state => { current = state; return null; }}</StoreSearch>);
    await waitForHomeGovernance(() => expect(current.lists.theme?.loading).toBe(false));
    expect(current.lists.theme?.items).toHaveLength(32);
    expect(current.rows).toHaveLength(32);
    expect(requests).toHaveLength(1);
    expect(requests.every(path => path.startsWith('/api/-/search'))).toBe(true);
    await act(async () => current.setQuery('P'));
    if (!parallel) expect(current.lists.theme?.items).toHaveLength(0);
    await waitForHomeGovernance(() => expect(supersededSignal?.aborted).toBe(false));
    if (parallel) {
        await waitForHomeGovernance(() => expect(current.lists.theme?.items).toMatchObject([{ title: 'Palette intermediate' }]));
        expect(current.lists.theme?.loading).toBe(true);
    }
    vi.useFakeTimers();
    try {
        for (const query of ['Pa', 'Palette']) {
            await act(async () => {
                current.setQuery(query);
                await vi.advanceTimersByTimeAsync(0);
            });
            expect(current.query).toBe(query);
        }
        expect(supersededSignal?.aborted).toBe(true);
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    } finally {
        vi.useRealTimers();
    }
    await waitForHomeGovernance(() => expect(current.lists.theme?.loading).toBe(false));
    expect(current.lists.theme?.items).toMatchObject([{ title: 'Palette current' }]);
    await act(async () => retired.resolve(result('retired')));
    expect(current.lists.theme?.items).toMatchObject([{ title: 'Palette current' }]);
    expect(requests.map(path => new URL(path, serverUrl).searchParams.get('query'))).toEqual([null, 'P', 'Palette']);
    if (parallel) expect(siblingQueries).toEqual([null, 'P', 'Palette']);
    await screen.unmount();
});

it('browses pinned Design System listings through Registry Host', async () => {
    const serverUrl = 'https://store-design-system.test';
    const sourceId = 'design-systems';
    const commit = 'a'.repeat(40);
    const sourceUrl = 'https://github.com/example/designs/tree/main/systems';
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{
            id: sourceId, title: 'Design systems', url: sourceUrl,
            kinds: ['designSystem'], format: 'design-md', enabled: true, addedAt: 1,
        }] },
    }, 'updated', { handleExternalRequest: async request => {
        const url = new URL(request);
        const path = url.pathname + url.search;
        if (path === '/repos/example/designs/commits/main') return Response.json({ sha: commit });
        if (path === `/repos/example/designs/git/trees/${commit}?recursive=1`) return Response.json({ sha: commit, tree: [
            { path: 'systems/alpha', type: 'tree', mode: '040000', sha: commit },
            { path: 'systems/alpha/DESIGN.md', type: 'blob', mode: '100644', sha: commit },
        ] });
        return null;
    } });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    let current!: StoreSearchState;
    const screen = await renderScreen(<StoreSearch kind="designSystem" demand={{ presented: true }} sourceIds={[sourceId]}
        fields={fields}>{state => { current = state; return null; }}</StoreSearch>);
    await waitForHomeGovernance(() => expect(current.rows).toMatchObject([{ kind: 'designSystem', sourceId, itemId: 'alpha', version: commit }]));
    await screen.unmount();
});

it('filters Apps by declared database category without matching database words in unrelated apps', async () => {
    const serverUrl = 'https://store-database-category.test';
    const sourceId = 'database-catalog';
    const requests: string[] = [];
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{
            id: sourceId, title: 'Service templates', url: `${serverUrl}/service-templates.json`,
            kinds: ['app'], format: 'coolify-templates', enabled: true, addedAt: 1,
        }] },
    }, 'updated', { handleRequest: async path => {
        requests.push(path);
        return path === '/service-templates.json' ? Response.json({
            autobase: { slogan: 'PostgreSQL management', category: 'database' },
            'redis-insight': { slogan: 'Redis tools', category: 'database,observability,developer-tools' },
            wordpress: { slogan: 'A website with a database', category: 'cms', tags: ['database'] },
        }) : null;
    } });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    let current!: StoreSearchState;
    const screen = await renderScreen(<StoreSearch kind="app" demand={{ presented: true }} sourceIds={[sourceId]}
        fields={fields} curationComplete initialFilters={{ category: { include: ['database'], exclude: [] } }}>
        {state => { current = state; return null; }}
    </StoreSearch>);
    await waitForHomeGovernance(() => expect(current.lists.app?.items).toHaveLength(3));
    expect(current.rows.map(row => 'itemId' in row ? row.itemId : null)).toEqual(['autobase', 'redis-insight']);
    expect(current.query).toBe('');
    await act(async () => current.filter.setFilters({}));
    expect(current.rows).toHaveLength(3);
    // Category filtering uses metadata already read for the directory, never template bodies.
    expect(requests.some(path => /\.ya?ml$/.test(path))).toBe(false);
    await screen.unmount();
});

it('lets human and agent compose the same Store narrowing, refuses hidden/ambiguous/retired owners and preserves qualified matches', async () => {
    const serverUrl = 'https://store-mounted-search.test';
    const catalogs = ['one', 'two'].map(id => createRegistryPluginCatalogFixture({
        sourceUrl: `${serverUrl}/${id}.json`, entries: [{ pluginId: 'sample.shared', title: 'Shared tool' }],
    }));
    const requests: string[] = [];
    let failSecond = false;
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: catalogs.map(catalog => ({
            id: catalog.source.id, title: catalog.source.title, url: catalog.source.sourceUrl,
            kinds: ['plugin'], format: 'happier-catalog', enabled: true, addedAt: 1,
        })) },
    }, 'updated', { handleRequest: async path => {
        const catalog = catalogs.find(candidate => new URL(candidate.source.sourceUrl).pathname === path);
        if (!catalog) return null;
        requests.push(path);
        if (failSecond && path === '/two.json') return new Response(null, { status: 503 });
        return Response.json(catalog);
    } });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const machines = Array.from({ length: 128 }, (_, index) => createMachineFixture({ id: `held-${index}` }));
    storage.setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
        machineListByServerId: { [fixture.home.id]: machines } });
    const sourceId = catalogs[0]!.source.id;
    const category = storeEditorialGroupKey(sourceId, 'browser');
    const job = storeEditorialGroupKey(sourceId, 'browse');
    const curation = [{ sourceId, discovery: { items: [{ id: 'shared', title: 'Shared tool', reference: {
        type: 'registryItem' as const, kind: 'plugin' as const, sourceId, itemId: 'sample.shared', version: '1.2.3',
    } }], categories: [{ id: 'browser', title: 'Browser', items: ['shared'] }],
    jobs: [{ id: 'browse', title: 'Browse', description: 'Use a browser', glyph: 'globe',
        groups: [{ title: 'Choices', items: ['shared'] }] }] } }];
    let current!: StoreSearchState;
    const render = (state: StoreSearchState) => {
        current = state;
        return <><CompactSearchField testID="store.query" value={state.query} onChangeText={state.setQuery} placeholder="Search" />
            {state.rows.map(native => {
                const row = state.projections.get(native)!;
                return <View key={row.key} testID={`store.result.${row.key}`} accessibilityLabel={row.summary.title} />;
            })}</>;
    };
    const tree = (presented: boolean, statedFields?: readonly ('kind' | 'source' | 'category' | 'job')[]) =>
        <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
        <StoreSearch kind="plugin" demand={{ presented }} sourceIds={catalogs.map(catalog => catalog.source.id)}
            fields={fields} curation={curation} curationComplete {...(statedFields ? { statedFields } : {})}>{render}</StoreSearch>
    </PluginSurfaceFocusEligibilityProvider>;
    const screen = await renderScreen(tree(true));
    const executor = createDefaultActionExecutor();
    const scope = storage.getState().settingsScope!;
    const target = { column: 'store' as const, ...scope };
    const context = { surface: 'agent' as const, serverId: scope.serverId, runtimeAccountId: scope.accountId };
    const set = (filters: StoreSearchState['filter']['filters'], searchQuery?: string) => executor.execute(
        'settings.column.filter.set', { ...target, filters, ...(searchQuery === undefined ? {} : { searchQuery }) }, context);
    const condition = (value: string) => ({ include: [value], exclude: [] });
    const keys = () => current.rows.map(row => current.projections.get(row)!.key);
    await waitForHomeGovernance(() => expect(current.rows).toHaveLength(2));
    expect(new Set(keys()).size).toBe(2);
    const selected = { category: condition(category), job: condition(job), kind: condition('plugin'), source: condition(sourceId) };
    const beforeNarrow = requests.length;
    await act(async () => { current.filter.setFilters(selected); });
    await act(async () => screen.findHostByTestId('store.query')!.props.onChangeText('Shared'));
    await waitForHomeGovernance(() => expect(current.rows).toHaveLength(1));
    // A page control that already states the kind (the search page's kind segment) leaves it out of the tokens,
    // while the condition still narrows: one indicator per condition.
    expect(current.filter.conditionWords.split(', ')).toContain('plugin');
    await screen.update(tree(true, ['kind']));
    expect(current.filter.conditionWords.split(', ')).not.toContain('plugin');
    expect(current.filter.conditionWords.split(', ')).toContain(sourceId);
    expect(current.rows).toHaveLength(1);
    await screen.update(tree(true));
    await waitForHomeGovernance(() => expect(current.lists.plugin?.loading).toBe(false));
    expect(requests.slice(beforeNarrow)).toContain('/one.json');
    expect(requests.slice(beforeNarrow)).not.toContain('/two.json');
    const expected = keys();
    expect(current.rows[0]).toMatchObject({ sourceId, itemId: 'sample.shared', version: '1.2.3' });
    expect(screen.findHostByTestId(`store.result.${expected[0]}`)).not.toBeNull();
    await act(async () => { expect(await set({}, '')).toMatchObject({ ok: true }); });
    await act(async () => { expect(await set({ source: selected.source, kind: selected.kind }, 'Shared')).toMatchObject({ ok: true }); });
    await act(async () => { expect(await set(selected)).toMatchObject({ ok: true }); });
    await waitForHomeGovernance(() => expect(keys()).toEqual(expected));
    expect(screen.findHostByTestId('store.query')!.props.value).toBe('Shared');
    await act(async () => { expect(await set({ ...selected, category: undefined })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' }); });
    const { category: _category, ...withoutCategory } = selected;
    await act(async () => { expect(await set(withoutCategory)).toMatchObject({ ok: true }); });
    expect(current.filter.filters).toEqual(withoutCategory);
    expect(current.query).toBe('Shared');
    await act(async () => { await executor.execute('settings.column.filter.clear', target, context); });
    await waitForHomeGovernance(() => expect(current.rows).toHaveLength(2));
    expect(current.query).toBe('Shared');
    expect((await executor.execute('settings.column.filter.get', target, context))).toMatchObject({ ok: true,
        result: { searchQuery: 'Shared', filters: {}, matchedCount: 2 } });
    const beforeRefresh = current.rows;
    let beforeRequests = requests.length;
    await act(async () => { current.lists.plugin!.refresh(); });
    await waitForHomeGovernance(() => expect(requests.length).toBeGreaterThan(beforeRequests));
    await waitForHomeGovernance(() => expect(current.lists.plugin?.loading).toBe(false));
    expect(current.rows.filter((row, index) => row !== beforeRefresh[index])).toHaveLength(0);
    catalogs[0]!.entries[0]!.display.title = 'Shared changed';
    beforeRequests = requests.length;
    await act(async () => { current.lists.plugin!.refresh(); });
    await waitForHomeGovernance(() => expect(requests.length).toBeGreaterThan(beforeRequests));
    await waitForHomeGovernance(() => expect(current.lists.plugin?.items[0]?.title).toBe('Shared changed'));
    expect(current.rows.filter((row, index) => row !== beforeRefresh[index])).toHaveLength(1);
    failSecond = true;
    await act(async () => { current.lists.plugin!.refresh(); });
    await waitForHomeGovernance(() => expect(current.filter.result.coverage).toBe('partial'));
    await waitForHomeGovernance(() => expect(current.lists.plugin?.loading).toBe(false));
    expect(current.rows).toHaveLength(2);
    expect(await executor.execute('settings.column.filter.get', target, context)).toMatchObject({ ok: true,
        result: { matchedCount: 2, coverage: 'partial' } });
    // A new failed query cannot borrow retained rows from the previous query;
    // identical zero rows mean incomplete coverage until that source recovers.
    await act(async () => { current.setQuery('no matching documentation'); });
    await waitForHomeGovernance(() => expect(current.lists.plugin?.loading).toBe(false));
    await waitForHomeGovernance(() => expect(current.rows).toHaveLength(0));
    expect(current.filter.result.coverage).toBe('partial');
    expect(current.lists.plugin?.sourceStatuses.find(source => source.id === catalogs[1]!.source.id)?.freshness).not.toBe('fresh');
    failSecond = false;
    await act(async () => { current.lists.plugin!.refresh(); });
    await waitForHomeGovernance(() => expect(current.filter.result.coverage).toBe('complete'));
    expect(current.rows).toHaveLength(0);
    await act(async () => { current.setQuery('Shared'); });
    await waitForHomeGovernance(() => expect(current.rows).toHaveLength(2));
    const beforeHide = requests.length;
    await screen.update(tree(false));
    expect(await set(selected)).toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
    expect(requests).toHaveLength(beforeHide);
    await screen.update(<>{tree(true)}{tree(true)}</>);
    expect(await set(selected)).toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
    await screen.update(tree(true));
    expect(await executor.execute('settings.column.filter.get', { ...target, accountId: 'retired' }, context))
        .toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
    expect(fixture.requests.some(request => request.path.startsWith('/v1/machines'))).toBe(false);
    await screen.unmount();
    expect(await set(selected)).toMatchObject({ ok: false, errorCode: 'client_surface_unavailable' });
});

it('keeps the result rows it hands the page while a kind republishes the same catalog', async () => {
    const serverUrl = 'https://store-stable-rows.test';
    const sourceId = 'stable-rows-catalog';
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{
            id: sourceId, title: 'Service templates', url: `${serverUrl}/service-templates.json`,
            kinds: ['app'], format: 'coolify-templates', enabled: true, addedAt: 1,
        }] },
    }, 'updated', { handleRequest: async path => path === '/service-templates.json' ? Response.json({
        autobase: { slogan: 'PostgreSQL management', category: 'database' },
        wordpress: { slogan: 'A website', category: 'cms' },
    }) : null });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    let current!: StoreSearchState;
    const handed = new Set<unknown>();
    const screen = await renderScreen(<StoreSearch kind="app" demand={{ presented: true }} sourceIds={[sourceId]}
        fields={fields} curationComplete>
        {state => { current = state; handed.add(state.rows); return null; }}
    </StoreSearch>);
    await waitForHomeGovernance(() => expect(current.lists.app?.items).toHaveLength(2));
    await waitForHomeGovernance(() => expect(current.lists.app?.loading).toBe(false));
    const settledRows = current.rows;
    handed.clear();
    // A refresh publishes loading, then the same catalog: nothing the results show changes.
    await act(async () => { await current.lists.app!.refresh(); });
    await waitForHomeGovernance(() => expect(current.lists.app?.loading).toBe(false));
    expect(current.rows).toHaveLength(2);
    expect({ republishedRows: [...handed].filter(rows => rows !== settledRows).length }).toEqual({ republishedRows: 0 });
    await screen.unmount();
});
