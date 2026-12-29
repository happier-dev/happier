import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { act, renderScreen, standardCleanup, flushHookEffects } from '@/dev/testkit';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';

// Native layout boundary: react-test-renderer has no host layout, so the page measures its content at the top; the page
// scroll view reports a 900px viewport (see `renderWindowedScreen`), and the windowed Directory then mounts what that
// viewport reaches, as a user sees it.
vi.mock('@/components/ui/popover/measure', async original => ({
    ...await original<typeof import('@/components/ui/popover/measure')>(),
    measureInWindow: async () => ({ x: 0, y: 0, width: 800, height: 600 }),
}));
installPromptRegistriesCommonModuleMocks({ storage: original => original() });
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const { createPlainPromptLibraryCatalogHomeFixture } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { resolveCompactAppDestinations, resolveDestinationRefFromHref } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { storage } = await import('@/sync/domains/state/storage');
const { StoreSearchPage } = await import('./StoreSearchPage');
const { StoreScreen } = await import('./StoreScreen');
const { StoreKindPage, StoreKindFrame, Directory } = await import('./StoreKindPage');
const { StoreDirectory: StoreQueryDirectory } = await import('./StoreSearch');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');

it.each(['populated', 'empty', 'failed', 'partial'] as const)('holds the initial Apps layout until curation settles %s', async outcome => {
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    onTestFinished(withPopoverWebGlobals());
    const { BUILT_IN_REGISTRY_SOURCES_V1 } = await import('@happier-dev/protocol/registries');
    const { MarketplaceIndexSourceSnapshotV1Schema, deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
    const serverUrl = `https://store-apps-layout-${outcome}.test`;
    const sourceUrl = `https://store-apps-curation-${outcome}.test/catalog.json`;
    const sourceId = deriveMarketplaceSourceId(sourceUrl);
    const failedUrls = ['https://unavailable-one.test/catalog.json', 'https://unavailable-two.test/catalog.json'];
    const failedSourceIds = failedUrls.map(deriveMarketplaceSourceId);
    const appSourceId = 'builtin:compose-catalog';
    let releaseCuration!: () => void;
    let pending = new Promise<void>(resolve => { releaseCuration = resolve; });
    let failCuration = outcome === 'failed';
    let appReads = 0;
    let curationReads = 0;
    const catalog = MarketplaceIndexSourceSnapshotV1Schema.parse({
        source: { id: sourceId, title: 'Curated apps', kind: 'user', sourceUrl },
        freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [], diagnostics: [],
        discovery: { items: outcome !== 'empty' ? [{ id: 'uptime', title: 'Uptime Kuma', reference: {
            type: 'registryItem', kind: 'app', sourceId: appSourceId, itemId: 'uptime-kuma',
        } }] : [], categories: outcome !== 'empty' ? [{ id: 'monitoring', title: 'Monitoring', items: ['uptime'] }] : [], jobs: [] },
    });
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2,
            disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.filter(source => source.id !== appSourceId).map(source => source.id),
            sources: [{ id: sourceId, title: 'Curated apps', url: sourceUrl, format: 'happier-catalog',
                kinds: ['plugin'], enabled: true, addedAt: 1 }, ...(outcome === 'partial' ? failedUrls.map((url, index) => ({
                    id: failedSourceIds[index]!, title: `Unavailable ${index}`, url, format: 'happier-catalog' as const,
                    kinds: ['plugin' as const], enabled: true, addedAt: 1 })) : [])],
        },
    }, 'updated', { handleExternalRequest: async url => {
        if (url === sourceUrl) {
            curationReads += 1;
            await pending;
            return failCuration ? new Response(null, { status: 503 }) : Response.json(catalog);
        }
        if (url.startsWith('https://api.github.com/repos/coollabsio/coolify/commits/')) return Response.json({ sha: 'a'.repeat(40) });
        if (url.includes('/templates/service-templates.json')) {
            appReads += 1;
            return Response.json({ 'uptime-kuma': { name: 'Uptime Kuma', slogan: 'Monitor your services' },
                wordpress: { name: 'WordPress', slogan: 'Publish your blog' } });
        }
        return new Response(null, { status: 503 });
    } });
    onTestFinished(async () => { releaseCuration(); await standardCleanup(); await fixture.dispose(); });
    function Page() {
        const [params, setParams] = React.useState<Record<string, string>>({ view: 'kind', kind: 'app' });
        const navigation = React.useMemo(() => ({ push: () => {}, replace: () => {}, back: () => {},
            setParams: (values: Record<string, string | undefined>) => setParams(previous => {
                const next = { ...previous };
                for (const [key, value] of Object.entries(values)) {
                    if (value === undefined) delete next[key]; else next[key] = value;
                }
                return next;
            }) }), []);
        return <DestinationInstanceHost tabId="apps-layout" ref={{ kind: 'plugins', params }} pathname="/plugins" focused visible
            navigation={navigation}><AppPaneProvider><StoreKindPage kind="app" presented /></AppPaneProvider></DestinationInstanceHost>;
    }
    const screen = await renderScreen(<Page />);
    // Both real reads run concurrently; a fast catalog must not become a temporary first section.
    await waitForHomeGovernance(() => expect(appReads).toBeGreaterThan(0));
    await waitForHomeGovernance(() => expect(curationReads).toBeGreaterThan(0));
    const { useRegistryItems } = await import('@/registries/useRegistryItems');
    // The section must stay held after the actual catalog has settled, not merely before its request starts.
    const { renderHook } = await import('@/dev/testkit');
    const loaded = await renderHook(() => useRegistryItems({ kind: 'app', query: '' }));
    await waitForHomeGovernance(() => expect(loaded.getCurrent().items).toHaveLength(2));
    expect(appReads).toBe(1);
    expect(screen.findAllByType(Directory)).toHaveLength(0);
    expect(screen.findAllByTestId('store.kind.app.loading').length).toBeGreaterThan(0);
    if (outcome === 'populated') {
        // Explicit search does not render the unknown browsing layout and must remain usable while it loads.
        // The Store's search stands open across the column (owner 12-19): no magnifier to press first.
        expect(screen.findAllHostsByTestId('store.kind.app.search:toggle')).toHaveLength(0);
        const changeQuery = (text: string) => screen.findAllByTestId('store.kind.app.search')
            .find(node => typeof node.props.onChangeText === 'function')!.props.onChangeText(text);
        await act(async () => { changeQuery('WordPress'); });
        expect(screen.root.findByType(StoreKindFrame).props.query).toBe('WordPress');
        await waitForHomeGovernance(() => expect(screen.findAllByType(Directory).flatMap(node => node.props.rows)
            .map((row: { title: string }) => row.title)).toEqual(['WordPress']));
        await act(async () => { changeQuery(''); });
        await waitForHomeGovernance(() => expect(screen.findAllByType(Directory)).toHaveLength(0));
    }
    const readsBeforeCuration = appReads;
    await act(async () => { releaseCuration(); });
    let retryCuration: (() => Promise<void>) | undefined;
    if (outcome === 'failed') {
        await waitForHomeGovernance(() => expect(screen.root.findAllByType(SurfaceStateCard)
            .some(node => node.props.testID === 'store.kind.app.failure')).toBe(true));
        // A failed cold curation hides nothing (J03): the catalog's own rows list under the curated source's line.
        await waitForHomeGovernance(() => expect(screen.findAllByType(Directory).flatMap(node => node.props.rows)).toHaveLength(2));
        const failure = screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'store.kind.app.failure');
        expect(failure).toBeDefined();
        const { RegistrySourcesUnavailable } = await import('@/components/capabilities/add/RegistrySourcesUnavailable');
        retryCuration = screen.root.findAllByType(RegistrySourcesUnavailable)[0]!.props.failures
            .find((entry: { key: string }) => entry.key === sourceId)!.onRetry;
        failCuration = false;
        pending = new Promise<void>(resolve => { releaseCuration = resolve; });
        const beforeRetry = curationReads;
        await act(async () => { void failure!.props.action.onPress(); });
        await waitForHomeGovernance(() => expect(curationReads).toBeGreaterThan(beforeRetry));
        expect(screen.findAllByType(Directory).flatMap(node => node.props.rows)).toHaveLength(2);
        await act(async () => { releaseCuration(); });
    }
    await waitForHomeGovernance(() => expect(screen.findAllByType(Directory).flatMap(node => node.props.rows)).toHaveLength(2));
    const directory = screen.findAllByType(Directory)[0]!;
    expect(directory.props.rows).toHaveLength(2);
    if (outcome === 'populated') {
        const heldRows = directory.props.rows;
        for (const id of ['store.kind.app.newApp']) {
            const menu = () => screen.findAllByTestId(id + '.menu').find(node => typeof node.props.onOpenChange === 'function')!;
            expect(screen.findAllByTestId(id + '.menu').some(node => typeof node.props.onOpenChange === 'function')).toBe(true);
            await act(async () => { menu().props.onOpenChange(true); });
            await flushHookEffects();
            expect(screen.findAllByTestId('store.kind.app.loading')).toHaveLength(0);
            expect(screen.findAllByType(Directory)[0]?.props.rows).toBe(heldRows);
            await act(async () => { menu().props.onOpenChange(false); });
        }
    }
    if (outcome === 'partial') expect(directory.props.list.sourceFailures.map((failure: { sourceId: string }) => failure.sourceId))
        .toEqual(failedSourceIds);
    expect(directory.props.groups.map((group: { key: string }) => group.key)).toEqual(outcome !== 'empty'
        ? [`category:${JSON.stringify([sourceId, 'monitoring'])}`, `source:${appSourceId}`]
        : [`source:${appSourceId}`]);
    // Curation arrival itself never repeats the Apps read, including after an explicit search.
    expect(appReads).toBe(readsBeforeCuration);
    if (retryCuration) {
        // Once admitted, the exact same curation read may fail again without withdrawing or regrouping healthy rows.
        const heldGroups = directory.props.groups;
        const heldRows = directory.props.rows;
        failCuration = true;
        pending = new Promise<void>(resolve => { releaseCuration = resolve; });
        let refresh!: Promise<void>;
        const beforeRefresh = curationReads;
        await act(async () => { refresh = retryCuration!(); });
        await waitForHomeGovernance(() => expect(curationReads).toBeGreaterThan(beforeRefresh));
        expect(screen.findAllByType(Directory)[0]!.props.rows).toBe(heldRows);
        expect(screen.findAllByType(Directory)[0]!.props.groups).toBe(heldGroups);
        await act(async () => { releaseCuration(); await refresh; });
        expect(screen.findAllByType(Directory)[0]!.props.rows).toBe(heldRows);
        expect(screen.findAllByType(Directory)[0]!.props.groups).toBe(heldGroups);
        expect(screen.root.findByType(StoreQueryDirectory).props.curationComplete).toBe(false);
        expect(appReads).toBe(1);
    }
});

it('does not call catalogs that wait for a Machine unreachable in the all-kind results (F2b)', async () => {
    await setup('search-needs-machine');
    // Search and Discover's catalog shelves both read every kind through this Directory: a catalog that waits for a
    // Machine is that kind page's prerequisite, not "Couldn't reach N sources" (QA-SHELL-1114 F2/F2b).
    const screen = await renderScreen(<Directory kind="search" rows={[]} groups={[]} query="review" sourceTitle={id => id}
        list={{ loading: false, hasNextPage: false, sourceFailures: [
            { sourceId: 'builtin:skills-sh', status: { state: 'needs_machine' }, onRetry: () => {} },
            { sourceId: 'builtin:chrome-web-store', status: { state: 'needs_machine' }, onRetry: () => {} },
            { sourceId: 'builtin:mcp-registry', status: { state: 'unreachable' }, onRetry: () => {} },
        ] }} />);
    const { RegistrySourcesUnavailable } = await import('@/components/capabilities/add/RegistrySourcesUnavailable');
    const failures = screen.root.findAllByType(RegistrySourcesUnavailable).flatMap(node => node.props.failures.map((failure: { key: string }) => failure.key));
    expect(failures).toEqual(['builtin:mcp-registry']);
});

it('keeps a cold failed Skills read distinct from empty and retries the existing owner', async () => {
    await setup('skill-failed-state');
    const retry = vi.fn();
    const raw = 'Scoped RPC socket disconnected during Machine preparation';
    const screen = await renderScreen(<Directory kind="skill" rows={[]} groups={[]} query="" sourceTitle={() => 'skills.sh'}
        list={{ loading: false, hasNextPage: false, error: raw, status: { state: 'needs_machine' }, refresh: retry }} />);
    expect(screen.findAllByTestId('store.kind.skill.empty').length).toBeGreaterThan(0);
    const notice = screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'store.kind.skill.failure');
    expect(notice).toBeDefined();
    expect(screen.getTextContent()).not.toContain(raw);
    await act(async () => { notice!.props.action.onPress(); });
    expect(retry).toHaveBeenCalledTimes(1);
});

/**
 * Render with a measured scroll host: the page ScrollView exposes its content node (the span measurement above reads it)
 * and reports a 900px viewport through its own onLayout, so the windowed Directory mounts what that viewport reaches.
 */
async function renderWindowedScreen(element: React.ReactElement) {
    const content = {};
    const screen = await renderScreen(element, {
        createNodeMock: node => (node.type === 'ScrollView' ? { getInnerViewRef: () => content, scrollTo: () => {} } : node.type === 'View' ? {} : null),
    });
    await giveViewport(screen);
    return screen;
}

let contentRevision = 0;

/** Report a measured viewport through the page scroll view's real layout handler (the zero-height renderer reports none). */
async function giveViewport(screen: Awaited<ReturnType<typeof renderScreen>>) {
    await act(async () => {
        const hosts = screen.root.findAll(candidate => typeof candidate.props.onScroll === 'function' && typeof candidate.props.onLayout === 'function');
        for (const node of hosts) {
            node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 800, height: 900 } } });
            // A content size report makes the page tracker re-measure the Directory against the new content.
            node.props.onContentSizeChange?.(800, 4000 + (contentRevision += 1));
        }
    });
}

async function setup(qualifier = 'cursors', withFailure = false, extensionCatalog?: string) {
    const serverUrl = `https://store-page-${qualifier}.test`;
    const sourceId = 'user:paged-mcp';
    const failedSourceId = 'user:failed-mcp';
    const cursors: (string | null)[] = [];
    let pendingRead: Promise<void> | null = null;
    let releaseRead: (() => void) | undefined;
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Paged MCP',
            format: 'mcp-registry', kinds: ['mcpServer'], url: 'https://paged-mcp.test', enabled: true, addedAt: 1 },
            ...(extensionCatalog ? [{ id: 'user:refused-extension-catalog', title: 'Extension catalog', format: 'happier-catalog',
                kinds: ['browserExtension'], url: extensionCatalog, enabled: true, addedAt: 1 }] : []),
            ...(withFailure ? [{ id: failedSourceId, title: 'Unavailable MCP', format: 'mcp-registry', kinds: ['mcpServer'],
                url: 'https://failed-mcp.test', enabled: true, addedAt: 1 }] : [])] },
    }, 'updated', { handleExternalRequest: async href => {
        const url = new URL(href);
        // Retry reads the failed source only; hold that HTTP response to observe warm loading.
        if (url.hostname === 'failed-mcp.test') await pendingRead;
        if (url.hostname !== 'paged-mcp.test') return new Response(null, { status: 503 });
        const cursor = url.searchParams.get('cursor');
        cursors.push(cursor);
        await pendingRead;
        const index = cursor === 'two' ? 2 : cursor === 'three' ? 3 : 1;
        if (qualifier === 'preview') return Response.json({ servers: [1, 2, 3, 4, 5, 6].map(n => ({ server: { name: `example/tool-${n}`,
            title: `Tool ${n}`, description: 'A tool', version: '1.0.0', remotes: [{ type: 'streamable-http', url: `https://tools.test/t${n}` }] } })),
            metadata: { count: 6 } });
        return Response.json({ servers: [{ server: { name: `example/page-${index}`, title: `Page ${index}`, description: 'Paged tool',
            version: '1.0.0', remotes: [{ type: 'streamable-http', url: `https://tools.test/${index}` }] } }],
            metadata: { count: 1, ...(index < 3 ? { nextCursor: index === 1 ? 'two' : 'three' } : {}) } });
    } });
    onTestFinished(async () => { releaseRead?.(); await standardCleanup(); await fixture.dispose(); });
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
    const target = resolveDestinationRefFromHref(catalog, '/plugins?view=search')!;
    const initial = { kind: { include: ['mcpServer'], exclude: [] }, source: { include: [sourceId, ...(withFailure ? [failedSourceId] : [])], exclude: [] } };
    function Page(props: Readonly<{ kind?: 'mcpServer' | 'browserExtension'; filters?: string; query?: string; presented?: boolean; focused?: boolean; dispatch?: boolean }>) {
        const presented = props.presented ?? true;
        const [params, setParams] = React.useState<Record<string, string>>({ ...target.params,
            filters: props.filters ?? JSON.stringify(initial), ...(props.query ? { q: props.query } : {}) });
        // The workspace owner keeps one navigation object per tab.
        const navigation = React.useMemo(() => ({ push: () => {}, replace: () => {}, back: () => {},
            setParams: (values: Record<string, string | undefined>) => setParams(previous => {
                const next = { ...previous };
                for (const [key, value] of Object.entries(values)) {
                    if (value === undefined) delete next[key]; else next[key] = value;
                }
                return next;
            }) }), []);
        // The workspace retains its route reference until params change; an equal parent render publishes no route.
        const destination = React.useMemo(() => ({ ...target, params }), [params]);
        return <DestinationInstanceHost tabId="store-page" ref={destination} pathname="/plugins" focused={props.focused ?? presented} visible={presented}
            navigation={navigation}>
            <AppPaneProvider>{props.dispatch ? <StoreScreen /> : props.kind ? <StoreKindPage kind={props.kind} presented={presented} />
                : <StoreSearchPage presented={presented} />}</AppPaneProvider>
        </DestinationInstanceHost>;
    }
    return { Page, cursors, sourceId, pauseReads: () => {
        pendingRead = new Promise<void>(resolve => { releaseRead = resolve; });
        return () => { releaseRead?.(); pendingRead = null; };
    } };
}

it('keeps loaded Search coverage in place through a warm native loading phase', async () => {
    const { Page, pauseReads } = await setup('continuity', true);
    const screen = await renderWindowedScreen(<Page />);
    await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.kind.search.moreNote').length).toBeGreaterThan(0));
    const note = screen.findAllByTestId('store.kind.search.moreNote')[0];
    // The real Retry forces the same warm loading publication as the live Back trace;
    // hold only the upstream HTTP response, not native read logic or its result.
    const resume = pauseReads();
    try {
        await screen.update(<Page presented={false} />);
        await screen.update(<Page />);
        const failure = screen.root.findAllByType(SurfaceStateCard).find(node =>
            node.props.testID === 'store.kind.search.failure');
        expect(failure).toBeDefined();
        await act(async () => { void failure!.props.action.onPress(); });
        await waitForHomeGovernance(() => expect(screen.root.findByType(Directory).props.list.loading).toBe(true));
        // Live Chrome restores7736 first, then losing this54px block clamps it to7682.
        expect(screen.getTextContent()).toContain('Page 1');
        expect(screen.findAllByTestId('store.kind.search.moreNote')[0] === note).toBe(true);
    } finally { resume(); }
    await waitForHomeGovernance(() => expect(screen.root.findByType(Directory).props.list.loading).toBe(false));
    expect(screen.findAllByTestId('store.kind.search.moreNote')[0] === note).toBe(true);
});

it('reads Store Search in a visible unfocused destination and leaves a hidden destination idle', async () => {
    const { Page, cursors } = await setup('visible-unfocused');
    const screen = await renderWindowedScreen(<Page dispatch presented={false} focused={false} />);
    expect(cursors).toEqual([]);
    await screen.update(<Page dispatch presented focused={false} />);
    await waitForHomeGovernance(() => {
        expect(cursors).toEqual([null]);
        expect(screen.getTextContent()).toContain('Page 1');
    });
});

it('uses the current native cursor after each actual Search page load', async () => {
    const { Page, cursors } = await setup();
    const screen = await renderWindowedScreen(<Page />);
    await waitForHomeGovernance(() => expect(cursors).toEqual([null]));
    await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.kind.search.loadMore').length).toBeGreaterThan(0));
    await act(async () => { screen.pressByTestId('store.kind.search.loadMore'); });
    await waitForHomeGovernance(() => expect(cursors).toEqual([null, 'two']));
    await act(async () => { screen.pressByTestId('store.kind.search.loadMore'); });
    await waitForHomeGovernance(() => expect(cursors).toEqual([null, 'two', 'three']));
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Page 3'));
    expect(screen.findAllByTestId('store.kind.search.loadMore')).toHaveLength(0);
});

it('mounts the shared kind controller and composes exclusions before native acquisition', async () => {
    const { Page, sourceId } = await setup();
    const screen = await renderWindowedScreen(<Page kind="mcpServer" />);
    const scope = storage.getState().settingsScope!;
    const executor = createDefaultActionExecutor();
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Page 1'));
    await act(async () => {
        expect(await executor.execute('settings.column.filter.set', { column: 'store', ...scope,
            filters: { source: { include: [], exclude: [sourceId] } }, searchQuery: 'Page' },
        { surface: 'agent', serverId: scope.serverId, runtimeAccountId: scope.accountId })).toMatchObject({ ok: true });
    });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).not.toContain('Page 1'));
    expect(await executor.execute('settings.column.filter.get', { column: 'store', ...scope },
        { surface: 'agent', serverId: scope.serverId, runtimeAccountId: scope.accountId })).toMatchObject({ ok: true,
        result: { searchQuery: 'Page', filters: { source: { include: [], exclude: [sourceId] } } } });
});

it.each([
    { name: 'browser extensions included', include: ['browserExtension'], exclude: [], showsInstall: true },
    { name: 'browser extensions excluded', include: ['app', 'browserExtension'], exclude: ['browserExtension'], showsInstall: false },
    { name: 'Apps only', include: ['app'], exclude: [], showsInstall: false },
])('only shows the pasted extension result when admitted: $name', async ({ include, exclude, showsInstall }) => {
    const { Page } = await setup(`pasted-${include.join('-')}-${exclude.join('-')}`);
    const screen = await renderWindowedScreen(<Page query={`https://chromewebstore.google.com/detail/reader/${'a'.repeat(32)}`}
        filters={JSON.stringify({ kind: { include, exclude } })} />);
    const directory = () => screen.root.findByType(Directory);
    await waitForHomeGovernance(() => expect(directory().props.list.loading).toBe(false));
    expect(screen.findByTestId('store.browserExtension.link.add') !== null).toBe(showsInstall);
    expect(directory().props.showEmptyState).toBe(!showsInstall);
});

it('keeps the pasted install available on Browser Extensions when its catalog refuses', async () => {
    const { Page } = await setup('refused-extension-catalog', false, 'https://refused-catalog.test/catalog.json');
    const extensionId = 'a'.repeat(32);
    const screen = await renderWindowedScreen(<Page kind="browserExtension"
        query={`https://chromewebstore.google.com/detail/reader/${extensionId}`}
        filters={JSON.stringify({ source: { include: ['user:refused-extension-catalog'], exclude: [] } })} />);
    const directory = () => screen.root.findByType(Directory);
    await waitForHomeGovernance(() => expect(directory().props.list.sourceFailures).toContainEqual(
        expect.objectContaining({ sourceId: 'user:refused-extension-catalog', status: { state: 'unreachable' } }),
    ));
    const add = screen.findHostByTestId('store.browserExtension.link.add');
    expect(add).not.toBeNull();
    expect(add?.props.accessibilityState?.disabled).not.toBe(true);
    expect(directory().props.showEmptyState).toBe(false);
});

it('keeps malformed kind narrowing unavailable instead of browsing all sources', async () => {
    const { Page, cursors } = await setup();
    const screen = await renderScreen(<Page kind="mcpServer" filters="{" />);
    expect(screen.findAllByTestId('store.search.invalid').length).toBeGreaterThan(0);
    expect(cursors).toHaveLength(0);
});

it('waits for Account Software declarations without selecting an ambient Machine', async () => {
    const { Page, cursors } = await setup();
    const screen = await renderScreen(<Page filters={JSON.stringify({ kind: { include: ['software'], exclude: [] } })} />);
    await flushHookEffects();
    expect(screen.findAllByTestId('store.kind.software.state')).toHaveLength(0);
    expect(screen.findAllByTestId('store.search.software.machine')).toHaveLength(0);
    expect(screen.root.findByType(Directory).props.list.loading).toBe(true);
    expect(cursors).toHaveLength(0);
});

it('previews each kind in an all-kind search and opens the rest behind that kind\'s All N (TASTE-S4060 D6)', async () => {
    const { Page } = await setup('preview');
    const screen = await renderWindowedScreen(<Page filters="{}" />);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Tool 1'));
    const directory = () => screen.root.findByType(Directory);
    await waitForHomeGovernance(() => expect(new Set(directory().props.rows.map((row: { group: string }) => row.group)).size).toBeGreaterThan(1));
    // All kinds: four MCP rows, the other two behind the MCP section's own All 6.
    expect(directory().props.rows.filter((row: { group: string }) => row.group === 'mcpServer')).toHaveLength(4);
    const all = directory().props.groupAction?.('mcpServer');
    // This Home's curated marketplace and ACP registry don't answer here, so MCP's total is unknown: its All carries no
    // count rather than claiming the six loaded rows are everything (LV-JUDGE-1102 UI-FIX-D (3)).
    expect(all).toMatchObject({ label: 'capabilities.store.search.all', kind: 'link' });
    await act(async () => { all!.onPress(); });
    // The link chooses that kind: every MCP row, and no preview links.
    await waitForHomeGovernance(async () => { await giveViewport(screen); expect(screen.getTextContent()).toContain('Tool 6'); });
    expect(directory().props.rows.every((row: { group: string }) => row.group === 'mcpServer')).toBe(true);
    expect(directory().props.groupAction).toBeUndefined();
});

it('lists the built-in pets in an all-kind search though no pet catalog answers (PET-STORE-UI, 14:31Z Store crash)', async () => {
    const { Page } = await setup('preview');
    const screen = await renderWindowedScreen(<Page filters="{}" />);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Tool 1'));
    const directory = () => screen.root.findByType(Directory);
    await waitForHomeGovernance(() => expect(directory().props.rows.filter((row: { group: string }) => row.group === 'pet')
        .map((row: { key: string }) => row.key)).toContain('pet|builtIn|blink'));
});

it.each(['search', 'bots'] as const)('finds standalone Bot templates in %s', async surface => {
    const { default: StoreBotsKindSurface } = await import('./StoreBotsKindSurface');
    const home = `https://standalone-bots-${surface}.test`;
    const sources = ['garden', 'kitchen'].map(name => ({
        id: `user:${name}-bots`, title: name, format: 'happier-catalog' as const,
        kinds: ['botTemplate' as const], url: `${home}/${name}.json`, enabled: true, addedAt: 1,
    }));
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(home, { key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources } }, 'updated', {
        handleRequest: async path => {
            const source = sources.find(entry => new URL(entry.url).pathname === path);
            return source ? Response.json({ v: 1, kind: 'happier-catalog',
                items: [{ summary: { sourceId: source.id, kind: 'botTemplate',
                    itemId: `${source.title}-bot`, title: `The ${source.title} assistant`, version: '2' } }],
            }) : null;
        },
    });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
    const pathname = surface === 'bots' ? '/plugins/bots' : '/plugins';
    const target = resolveDestinationRefFromHref(catalog, surface === 'bots' ? pathname : '/plugins?view=search')!;
    const filters = { source: { include: sources.map(source => source.id), exclude: [] } };
    const screen = await renderWindowedScreen(<DestinationInstanceHost tabId={surface}
        ref={{ ...target, params: { ...target.params, filters: JSON.stringify(filters), query: 'assistant' } }}
        pathname={pathname} focused visible navigation={{ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }}>
        <AppPaneProvider>{surface === 'bots' ? <StoreBotsKindSurface kind="bot" input={{ mode: 'browse', presented: true }} />
            : <StoreSearchPage presented />}</AppPaneProvider>
    </DestinationInstanceHost>);
    await waitForHomeGovernance(() => {
        const titles = screen.findAllByType(Directory).flatMap(node => node.props.rows.map((row: { title: string }) => row.title));
        expect(titles).toContain('The garden assistant');
        expect(titles).toContain('The kitchen assistant');
    });
});

it('leaves a kind page\'s query and rows still when Discover re-renders without new curation facts', async () => {
    const { Page } = await setup('curation-locality');
    const screen = await renderWindowedScreen(<Page kind="mcpServer" />);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Page 1'));
    const query = () => screen.root.findByType(StoreQueryDirectory).props;
    // The curated source is unreachable here: its read settles failed, and the page's catalog facts stay the same.
    await waitForHomeGovernance(() => expect(query().curationComplete).toBe(false));
    const settled = query();
    // Discover renders again (its owner re-rendered) with the same pages and completeness.
    await screen.update(<Page kind="mcpServer" />);
    expect(query().curation).toBe(settled.curation);
    expect(query()).toBe(settled);
});

it.each(['starter', 'plugin'] as const)('keeps a failed %s catalog distinct from a successful empty search and retries its owner', async kind => {
    const { BUILT_IN_REGISTRY_SOURCES_V1 } = await import('@happier-dev/protocol/registries');
    const { MarketplaceIndexSourceSnapshotV1Schema, deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
    const { RegistrySourcesUnavailable } = await import('@/components/capabilities/add/RegistrySourcesUnavailable');
    const serverUrl = `https://store-${kind}-search-failure.test`;
    const sourceUrl = `https://${kind}-search.test/catalog.json`;
    const sourceId = kind === 'plugin' ? deriveMarketplaceSourceId(sourceUrl) : `user:${kind}-search`;
    const emptyCatalog = kind === 'starter' ? { schemaVersion: 1, starters: [] }
        : MarketplaceIndexSourceSnapshotV1Schema.parse({
            source: { id: sourceId, title: 'Team catalog', kind: 'user', sourceUrl },
            freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [], diagnostics: [],
        });
    let failed = false;
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2,
            disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.map(source => source.id),
            sources: [{ id: sourceId, title: 'Team catalog', format: 'happier-catalog', kinds: [kind],
                url: sourceUrl, enabled: true, addedAt: 1 }],
        },
    }, 'updated', { handleExternalRequest: async url => url === sourceUrl
        ? failed ? new Response(null, { status: 503 }) : Response.json(emptyCatalog)
        : new Response(null, { status: 503 }) });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const scope = storage.getState().settingsScope!;
    const executor = createDefaultActionExecutor();
    const read = () => executor.execute('registries.items.list', {
        kind, sourceIds: [sourceId], query: 'garden', refresh: true,
    }, { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId });
    // The same real Action/HTTP fixture first proves confirmed-empty, then a genuine catalog outage.
    expect(await read()).toMatchObject({ ok: true, result: { pages: [{ status: { state: 'ok' }, items: [] }] } });
    failed = true;
    expect(await read()).toMatchObject({ ok: true, result: { pages: [{ status: { state: 'unreachable' }, items: [] }] } });
    const filters = JSON.stringify({ kind: { include: [kind], exclude: [] }, source: { include: [sourceId], exclude: [] } });
    function Page() {
        const params = React.useMemo(() => ({ view: 'search', q: 'garden', filters }), []);
        const navigation = React.useMemo(() => ({ push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} }), []);
        return <DestinationInstanceHost tabId={`${kind}-search`} ref={{ kind: 'plugins', params }} pathname="/plugins" focused visible
            navigation={navigation}><AppPaneProvider><StoreSearchPage presented /></AppPaneProvider></DestinationInstanceHost>;
    }
    const screen = await renderScreen(<Page />);
    await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.kind.search.failure').length).toBeGreaterThan(0));
    expect(screen.findAllByTestId('store.kind.search.empty').length).toBeGreaterThan(0);
    const sourceFailure = screen.findAllByType(RegistrySourcesUnavailable).flatMap(node => node.props.failures)
        .find((failure: { key: string }) => failure.key === sourceId);
    expect(sourceFailure).toBeDefined();
    failed = false;
    await act(async () => { await sourceFailure.onRetry(); });
    await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.kind.search.empty').length).toBeGreaterThan(0));
    expect(screen.findAllByTestId('store.kind.search.failure')).toHaveLength(0);
});
