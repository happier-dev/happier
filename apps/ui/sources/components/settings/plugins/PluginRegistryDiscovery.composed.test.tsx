import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { DEFAULT_CURATED_MARKETPLACE_SOURCE_URL, COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1 } from '@happier-dev/protocol/marketplace';
import { BUILT_IN_REGISTRY_SOURCES_V1, HAPPIER_PICKS_SOURCE_ID } from '@happier-dev/protocol/registries';
import { installTimerCensus, renderHook, standardCleanup } from '@/dev/testkit';
import { createRegistryPluginCatalogFixture, createRegistryNpmPackageFixture } from '@/dev/testkit/fixtures/registryPluginCatalog';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';

const discoveryRoute = vi.hoisted(() => ({ pathname: '/', params: {} as Record<string, string>, reset: undefined as (() => void) | undefined }));
installPromptRegistriesCommonModuleMocks({ storage: original => original(), router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const router = createExpoRouterMock({ pathname: () => discoveryRoute.pathname, params: () => discoveryRoute.params });
    discoveryRoute.reset = router.resetParams;
    return router.module;
}, modal: async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module });
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const { createPlainPromptLibraryCatalogHomeFixture } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
await Promise.all([import('@/auth/storage/tokenStorage'), import('@/sync/domains/server/serverRuntime'),
    import('@/sync/domains/state/storage'), import('@/utils/system/runtimeFetch'),
    import('@/sync/runtime/orchestration/appliedActiveServerRuntime')]);
const { usePluginSettingsScreenState } = await import('./model/usePluginSettingsScreenState');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { renderSettingsView } = await import('@/dev/testkit/harness/settingsViewHarness');
const { PluginSettingsHomeScreen } = await import('./PluginSettingsHomeScreen');
const { PluginListingScreen } = await import('./listing/PluginListingScreen');
const { PluginDetailScreen } = await import('./detail/PluginDetailScreen');
const { PluginAddModal } = await import('./add/openPluginAddModal');
const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
function renderAddDialog(params: React.ComponentProps<typeof PluginAddModal>['params']) {
    return renderSettingsView(<CorePluginUiPresentationScope>
        <PluginAddModal onClose={() => {}} params={params} />
    </CorePluginUiPresentationScope>);
}

const { CapabilityAddModalBody } = await import('@/components/capabilities/add/CapabilityAddModal');
const actionFrontDoor = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { usePluginCatalog } = await import('./model/usePluginCatalog');
const { storeKinds } = await import('@/components/store/catalog/storeKinds');
const { StorePluginKind } = await import('@/components/store/StoreKindScreen');
const { StoreListingController } = await import('@/components/store/StoreListingController');
import type { StoreListingState } from '@/components/store/StoreListingController';

it('resolves a Store npm itemId to its admitted Plugin id and pin without listing or a title lookup', async () => {
    await setup('store-listing-pointer', { handleExternalRequest: npmBoundary() });
    const reads = observeRegistryReads();
    let current: StoreListingState = { kind: 'unavailable' };
    const screen = await renderSettingsView(<StoreListingController reference={{ type: 'registryItem', kind: 'plugin',
        sourceId: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, itemId: '@sample/one', version: '1.0.0',
    }} onClose={() => {}}>{state => { current = state; return null; }}</StoreListingController>);
    await waitForHomeGovernance(() => expect(current).toMatchObject({ kind: 'plugin', resolving: false, listing: {
        sourceId: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, itemId: '@sample/one', pluginId: 'sample.one', version: '1.0.0',
    } }));
    expect(reads.filter(read => read.action === 'registries.items.list')).toHaveLength(0);
    expect(reads.filter(read => read.action === 'registries.items.read')).toEqual([{ action: 'registries.items.read',
        input: { kind: 'plugin', sourceId: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, itemId: '@sample/one', version: '1.0.0' } }]);
    await screen.unmount();
});

it('consumes stable Store rows across equal/changed refresh, selected exact read and hidden demand with 128 held Machines', async () => {
    const entries = Array.from({ length: 100 }, (_, index) => ({ pluginId: `sample.store${index}`, title: `Store ${index}` }));
    const { fixture, sourceId, catalog, requests } = await setupCatalog('store-consumer-lifecycle', { entries });
    const { storage } = await import('@/sync/domains/state/storage');
    const { createMachineFixture } = await import('@/dev/testkit');
    const machines = Array.from({ length: 128 }, (_, index) => createMachineFixture({ id: `recorded-${index}` }));
    storage.setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
        machineListByServerId: { [fixture.home.id]: machines } });
    // Observe real timer boundaries. Attribute to the first app callsite, not a consumer
    // higher in the stack of a Registry/Action-owned deadline.
    const timers = installTimerCensus(stack => {
        const owner = stack.split('\n').find(line => line.includes('/sources/') && !line.includes('/dev/testkit/'));
        return owner && /\/components\/store\/|\/plugins\/model\/usePluginCatalog/.test(owner) ? 'store' : null;
    });
    onTestFinished(() => timers.stop());
    const reads = observeRegistryReads();
    let list!: ReturnType<typeof storeKinds.plugin.useList>;
    const input = { query: '', sourceIds: [sourceId] };
    const tree = (presented: boolean) => <StorePluginKind input={input} demand={{ presented }}>{value => {
        list = value;
        return null;
    }}</StorePluginKind>;
    const screen = await renderSettingsView(tree(false));
    expect(reads).toHaveLength(0);
    await screen.update(tree(true));
    await waitForHomeGovernance(() => expect(list.items).toHaveLength(100));
    const before = list.items;
    let requestCount = requests.length;
    await act(async () => { list.refresh(); });
    await waitForHomeGovernance(() => expect(requests.length).toBeGreaterThan(requestCount));
    await waitForHomeGovernance(() => expect(list.loading).toBe(false));
    expect.soft(list.items.filter((row, index) => row !== before[index])).toHaveLength(0);
    catalog.entries[42]!.display.title = 'Changed Store 42';
    requestCount = requests.length;
    await act(async () => { list.refresh(); });
    await waitForHomeGovernance(() => expect(requests.length).toBeGreaterThan(requestCount));
    await waitForHomeGovernance(() => expect(list.items[42]?.title).toBe('Changed Store 42'));
    expect.soft(list.items.filter((row, index) => row !== before[index])).toHaveLength(1);
    expect(reads.filter(read => read.action === 'registries.items.read')).toHaveLength(0);
    expect(timers.read().filter(timer => timer.consumer === 'store')).toHaveLength(0);
    const beforePreference = list.items;
    const beforePreferenceReads = reads.length;
    await act(async () => { storage.setState({ localSettings: { ...storage.getState().localSettings,
        pluginsCollectionViewV1: { installed: 'grid', discover: 'list' } } }); });
    expect(list.items).toBe(beforePreference);
    expect(reads).toHaveLength(beforePreferenceReads);
    await screen.update(tree(false));
    expect(timers.read().filter(timer => timer.consumer === 'store')).toHaveLength(0);
    const listsBeforeExact = reads.filter(read => read.action === 'registries.items.list').length;
    const selected = await renderHook(() => usePluginCatalog({ selection: {
        sourceId, pluginId: 'sample.store42', itemId: 'sample.store42', version: '1.2.3',
    } }));
    await waitForHomeGovernance(() => expect(selected.getCurrent().selectedItem?.summary.title).toBe('Changed Store 42'));
    expect(reads.filter(read => read.action === 'registries.items.list')).toHaveLength(listsBeforeExact);
    expect(reads.filter(read => read.action === 'registries.items.read')).toHaveLength(1);
    expect(fixture.requests.some(request => request.path.startsWith('/v1/machines'))).toBe(false);
    await selected.unmount();
    await screen.unmount();
});

function observeRegistryReads(includeSources = false) {
    const reads: { action: string; input: unknown }[] = [];
    const create = actionFrontDoor.createFrontDoorActionExecute;
    // Observe real Action dispatches; all admission, transport and projection remain real.
    const observation = vi.spyOn(actionFrontDoor, 'createFrontDoorActionExecute').mockImplementation((...args) => {
        const execute = create(...args);
        return Object.assign((...invocation: Parameters<typeof execute>) => {
            if (invocation[0] === 'registries.items.read' || invocation[0] === 'registries.items.list'
                || includeSources && invocation[0] === 'registries.sources.list') {
                reads.push({ action: invocation[0], input: invocation[1] });
            }
            return execute(...invocation);
        }, { prepare: execute.prepare });
    });
    onTestFinished(() => observation.mockRestore());
    return reads;
}

it('shares one Plugin Add source acquisition across selector, catalog and selected detail', async () => {
    const { sourceId } = await setupCatalog('add-shared-source');
    // Count one presented source revision, independently of the Home's initial catalog hydration.
    const { usePromptLibraryCatalogValue } = await import('@/sync/store/usePromptLibraryCatalog');
    const accountCatalog = await renderHook(() => usePromptLibraryCatalogValue('registry-sources'));
    await waitForHomeGovernance(() => expect(accountCatalog.getCurrent().status).toBe('ready'));
    const reads = observeRegistryReads(true);
    const screen = await renderAddDialog({ initialSelection: {
        sourceId, itemId: 'sample.plugin', version: '1.2.3',
    } });
    const config = () => screen.findAll(node => node.type === CapabilityAddModalBody)[0]!.props.config;
    await waitForHomeGovernance(() => expect(config().catalog.items).toHaveLength(1));
    expect(reads.filter(read => read.action === 'registries.sources.list')).toHaveLength(1);
    const { useRegistrySourceMutations } = await import('@/registries/useRegistrySourceMutations');
    const mutation = await renderHook(() => useRegistrySourceMutations());
    await waitForHomeGovernance(() => expect(mutation.getCurrent().ready).toBe(true));
    const before = reads.length;
    await act(async () => { await mutation.getCurrent().update({ sourceId, title: 'Renamed shared source' }); });
    await waitForHomeGovernance(() => expect(config().catalog.items[0]?.sourceTitle).toBe('Renamed shared source'));
    expect(reads.slice(before).filter(read => read.action === 'registries.sources.list')).toHaveLength(1);
    await mutation.unmount();
    await screen.unmount();
    await accountCatalog.unmount();
});

it('opens a scale-shaped Browse with zero body reads and reads only the selected native listing', async () => {
    const reads = observeRegistryReads();
    const entries = Array.from({ length: 100 }, (_, index) => ({ pluginId: `sample.plugin${index}`, title: `Plugin ${index}` }));
    const { hook, sourceId } = await setup('summary-cost', { entries });
    await act(async () => { hook.getCurrent().setActiveView('discover'); hook.getCurrent().setSelectedDiscoverSourceId(sourceId); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toHaveLength(100));
    expect(reads.filter(read => read.action === 'registries.items.read')).toHaveLength(0);
    const listing = { sourceId, pluginId: 'sample.plugin42', itemId: 'sample.plugin42', version: '1.2.3' };
    await act(async () => { hook.getCurrent().openDiscoverListing(listing); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toHaveLength(1));
    expect(hook.getCurrent().discoverEntries[0]).toMatchObject({ id: 'sample.plugin42', version: '1.2.3' });
    expect(reads.filter(read => read.action === 'registries.items.read')).toHaveLength(1);
});

it('narrows the Store Plugin adapter at acquisition by all selected source ids', async () => {
    const { fixture, sourceId } = await setup('store-source-scope', { curatedEntries: [
        { pluginId: 'curated.only', title: 'Curated only', review: 'approved' },
    ] });
    const reads = observeRegistryReads();
    const input = { query: '', sourceIds: [sourceId] };
    let presented = false;
    const hook = await renderHook(() => storeKinds.plugin.useList(input, { presented }));
    expect(hook.getCurrent().items).toEqual([]);
    expect(reads).toHaveLength(0);
    presented = true;
    await hook.rerender();
    await waitForHomeGovernance(() => expect(hook.getCurrent().loading).toBe(false));
    await waitForHomeGovernance(() => expect(hook.getCurrent().items).toHaveLength(1));
    expect(hook.getCurrent().items[0]?.sourceId).toBe(sourceId);
    const summary = storeKinds.plugin.summary(hook.getCurrent().items[0]!);
    expect(summary.ref).toMatchObject({ sourceId, itemId: 'sample.plugin', version: '1.2.3' });
    expect(reads.filter(read => read.action === 'registries.items.list').every(read =>
        JSON.stringify(read.input).includes(sourceId))).toBe(true);
    expect(reads.filter(read => read.action === 'registries.items.read')).toHaveLength(0);
    expect(fixture.requests.some(request => request.path.startsWith('/v1/machines'))).toBe(false);
});

it('opens a cold npm native pointer without any list-for-location and refuses mismatched Plugin identity', async () => {
    const reads = observeRegistryReads();
    const { hook } = await setup('npm-exact-cost', { handleExternalRequest: npmBoundary() });
    const listing = { sourceId: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1,
        pluginId: 'sample.one', itemId: '@sample/one', version: '1.0.0' };
    await act(async () => { hook.getCurrent().setActiveView('discover'); hook.getCurrent().openDiscoverListing(listing); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toHaveLength(1));
    expect(hook.getCurrent().discoverEntries[0]).toMatchObject({ id: 'sample.one', itemId: '@sample/one', version: '1.0.0' });
    expect(reads.filter(read => read.action === 'registries.items.list')).toHaveLength(0);
    expect(reads.filter(read => read.action === 'registries.items.read')).toHaveLength(1);
    await act(async () => { hook.getCurrent().openDiscoverListing({ ...listing, pluginId: 'sample.two' }); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().loadingDiscover).toBe(false));
    expect(hook.getCurrent().discoverEntries).toEqual([]);
});

it.each(['available', 'unavailable pin', 'withdrawn source'] as const)('opens an exact Add seed without browsing or substituting a different item: %s', async state => {
    const { sourceId } = await setup(`add-seed-${state.replaceAll(' ', '-')}`);
    const reads = observeRegistryReads();
    const screen = await renderAddDialog({ initialSelection: {
        sourceId: state === 'withdrawn source' ? 'removed-source' : sourceId,
        itemId: 'sample.plugin', version: state === 'unavailable pin' ? '9.9.9' : '1.2.3',
    } });
    const catalog = () => screen.findAll(node => node.type === CapabilityAddModalBody)[0]?.props.config.catalog;
    await waitForHomeGovernance(() => expect(catalog()?.loading).toBe(false));
    expect(catalog().items).toHaveLength(state === 'available' ? 1 : 0);
    expect(reads.filter(read => read.action === 'registries.items.list')).toHaveLength(0);
    expect(reads.filter(read => read.action === 'registries.items.read')).toHaveLength(state === 'withdrawn source' ? 0 : 1);
    if (state === 'withdrawn source') {
        const sourceSelect = screen.findAll(node => node.props.filter?.testID === 'plugins.add.registries.select')[0];
        await act(async () => { sourceSelect!.props.filter.renderPopoverContent({ close() {}, maxHeight: 400 }).props.onSelect('all'); });
    } else {
        await act(async () => { catalog().onQueryChange('sample'); });
    }
    await waitForHomeGovernance(() => expect(catalog().items).toHaveLength(1));
    expect(reads.some(read => read.action === 'registries.items.list')).toBe(true);
});

it.each([false, true])('withdraws Plugin Add catalog reads during registry administration and resumes current results (seed=%s)', async seeded => {
    const { sourceId, catalog } = await setupCatalog(`add-registry-demand-${seeded}`);
    const reads = observeRegistryReads();
    const { useRegistrySourceMutations } = await import('@/registries/useRegistrySourceMutations');
    const mutation = await renderHook(() => useRegistrySourceMutations());
    const screen = await renderAddDialog(seeded ? { initialSelection: {
        sourceId, itemId: 'sample.plugin', version: '1.2.3',
    } } : {});
    const config = () => screen.findAll(node => node.type === CapabilityAddModalBody)[0]!.props.config;
    await waitForHomeGovernance(() => expect(config().catalog.items).toHaveLength(1));
    const select = screen.findAll(node => node.props.filter?.testID === 'plugins.add.registries.select')[0]!;
    await act(async () => select.props.filter.renderPopoverContent({ close() {}, maxHeight: 400 }).props.onSelect('action:manage'));
    await waitForHomeGovernance(() => expect(screen.findByTestId('plugins.add:registries')).not.toBeNull());
    const before = reads.length;
    catalog.entries[0]!.display.title = 'Updated while managing sources';
    await waitForHomeGovernance(() => expect(mutation.getCurrent().ready).toBe(true));
    await act(async () => { await mutation.getCurrent().update({ sourceId, title: 'Updated source title' }); });
    // The visible source detail reads its own page for count/status. Hidden Browse/seed reads must stay withdrawn.
    expect(reads.slice(before)).toEqual([{ action: 'registries.items.list',
        input: expect.objectContaining({ kind: 'plugin', sourceIds: [sourceId] }) }]);
    const beforeReturn = reads.length;
    await screen.pressByTestIdAsync('plugins.add:back');
    await waitForHomeGovernance(() => expect(config().catalog.items[0]?.title).toBe('Updated while managing sources'));
    expect(reads.length).toBeGreaterThan(beforeReturn);
    await mutation.unmount();
});

it('says why a chosen listing could not be read instead of calling it missing', async () => {
    let broken = false;
    const npm = npmBoundary();
    await setupCatalog('add-detail-read-error', { handleExternalRequest: async url =>
        broken && url.startsWith('https://registry.npmjs.org/') && !url.includes('/-/v1/search') ? new Response(null, { status: 503 }) : npm(url) });
    const screen = await renderAddDialog({});
    const config = () => screen.findAll(node => node.type === CapabilityAddModalBody)[0]!.props.config;
    await waitForHomeGovernance(() => expect(config().catalog.items).toContainEqual(expect.objectContaining({ itemId: '@sample/one' })));
    const entry = config().catalog.items.find((item: { itemId: string }) => item.itemId === '@sample/one');
    broken = true;
    const detail = await renderSettingsView(<CorePluginUiPresentationScope>{config().renderDetail(entry)}</CorePluginUiPresentationScope>);
    const state = () => detail.findAll(node => node.props.kind !== undefined && node.props.title !== undefined && node.props.size === 'line')[0]?.props;
    await waitForHomeGovernance(() => expect(state()?.kind).toBe('error'));
    expect(state()?.title).not.toBe('settingsPlugins.surfaces.listingNotFoundTitle');
    broken = false;
    await act(async () => { state()!.action.onPress(); });
    await waitForHomeGovernance(() => expect(detail.findByTestId('plugins.add.detail.header')).not.toBeNull());
    await detail.unmount();
    await screen.unmount();
});

it('keeps closed catalogs idle and settles cold legacy npm links as unresolved without guessing a package or scanning', async () => {
    const reads = observeRegistryReads();
    await setup('legacy-npm-cost', { handleExternalRequest: npmBoundary() });
    const closed = await renderHook(() => usePluginCatalog({ enabled: false, browse: true }));
    expect(closed.getCurrent().discoverEntries).toEqual([]);
    expect(reads).toHaveLength(0);
    const legacy = await renderHook(() => usePluginCatalog({ selection: {
        sourceId: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, pluginId: 'sample.one',
    } }));
    await waitForHomeGovernance(() => expect(legacy.getCurrent().unresolvedListing).toBe(true));
    expect(legacy.getCurrent().loadingDiscover).toBe(false);
    expect(legacy.getCurrent().discoverEntries).toEqual([]);
    const screen = await renderSettingsView(<AppPaneProvider><PluginListingScreen
        sourceId={COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1} pluginId="sample.one" /></AppPaneProvider>);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('settings.plugins.listing.missing-action')).not.toBeNull();
        expect(screen.getTextContent()).toContain('settingsPlugins.catalog.browse');
    });
    await screen.unmount();
    expect(reads).toHaveLength(0);
});

it('refuses an unavailable reviewed npm pin without substituting latest or searching the source', async () => {
    const reads = observeRegistryReads();
    await setup('npm-pin-refusal', { handleExternalRequest: npmBoundary() });
    const selected = await renderHook(() => usePluginCatalog({ selection: {
        sourceId: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, pluginId: 'sample.one', itemId: '@sample/one', version: '9.9.9',
    } }));
    await waitForHomeGovernance(() => expect(selected.getCurrent().discoverError).not.toBeNull());
    expect(selected.getCurrent().discoverEntries).toEqual([]);
    expect(selected.getCurrent().selectedItem).toBeNull();
    expect(reads.filter(read => read.action === 'registries.items.list')).toHaveLength(0);
});

async function setupCatalog(suffix: string, options: Readonly<{
    entries?: Parameters<typeof createRegistryPluginCatalogFixture>[0]['entries'];
    curatedEntries?: Parameters<typeof createRegistryPluginCatalogFixture>[0]['entries'];
    handleExternalRequest?: (url: string) => Promise<Response | null>;
}> = {}) {
    const serverUrl = `https://plugin-discovery-${suffix}.test`;
    const sourceUrl = `${serverUrl}/catalog.json`;
    const catalog = createRegistryPluginCatalogFixture({ sourceUrl, entries: options.entries });
    const sourceId = catalog.source.id;
    const curated = createRegistryPluginCatalogFixture({ sourceUrl: DEFAULT_CURATED_MARKETPLACE_SOURCE_URL,
        kind: 'curated', entries: options.curatedEntries ?? [] });
    let unavailable = false;
    let pending: Promise<void> | null = null;
    const requests: string[] = [];
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Private catalog',
            format: 'happier-catalog', kinds: ['plugin'], url: sourceUrl, enabled: true, addedAt: 1 }] },
    }, 'updated', {
        handleRequest: async path => {
            if (path !== '/catalog.json') return null;
            requests.push(sourceUrl);
            await pending;
            return unavailable ? new Response(null, { status: 503 }) : Response.json(catalog);
        },
        handleExternalRequest: async url => {
            requests.push(url);
            const response = await options.handleExternalRequest?.(url);
            if (response) return response;
            if (url === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL) return Response.json(curated);
            if (url.startsWith('https://registry.npmjs.org/-/v1/search')) return Response.json({ total: 0, objects: [] });
            if (BUILT_IN_REGISTRY_SOURCES_V1.some(source => source.format === 'claude-marketplace' && source.url === url)) {
                return Response.json({ plugins: [] });
            }
            return null;
        },
    });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.setState({ localSettings: { ...storage.getState().localSettings,
        pluginsCollectionViewV1: { installed: 'list', discover: 'list' } } });
    return { fixture, sourceId, sourceUrl, requests, catalog,
        fail: () => { unavailable = true; }, recover: () => { unavailable = false; }, hold: (value: Promise<void> | null) => { pending = value; } };
}

async function setup(suffix: string, options: Parameters<typeof setupCatalog>[1] = {}) {
    const catalog = await setupCatalog(suffix, options);
    const { fixture, requests } = catalog;
    const hook = await renderHook(() => usePluginSettingsScreenState());
    onTestFailed(() => {
        const state = hook.getCurrent();
        console.error('Registry discovery boundary:', JSON.stringify({ requests, homeRequests: fixture.requests,
            sourceId: state.selectedDiscoverSourceId, entries: state.discoverEntries.map(entry => ({ id: entry.id, version: entry.version })),
            loading: state.loadingDiscover, loadingMore: state.loadingMoreDiscover, hasNextPage: state.discoverHasNextPage, error: state.discoverError }));
    });
    await waitForHomeGovernance(() => expect(hook.getCurrent().canRefreshDiscover).toBe(true));
    return { ...catalog, hook };
}

async function browse(hook: Awaited<ReturnType<typeof setup>>['hook']) {
    await act(async () => { hook.getCurrent().setActiveView('discover'); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toContainEqual(expect.objectContaining({ id: 'sample.plugin' })));
    await waitForHomeGovernance(() => expect(hook.getCurrent().loadingDiscover).toBe(false));
}

it('browses the Account source union without a Machine and keeps each source-qualified listing and reviewed version', async () => {
    const { hook, fixture, sourceId } = await setup('union', { curatedEntries: [{ pluginId: 'sample.plugin', title: 'Curated Sample', version: '2.0.0', review: 'approved' }] });
    await browse(hook);
    expect(hook.getCurrent().discoverSources.map(source => source.id)).toEqual(expect.arrayContaining([sourceId, HAPPIER_PICKS_SOURCE_ID, COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1]));
    expect(hook.getCurrent().discoverSources.filter(source => source.id === COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1)).toHaveLength(1);
    expect(hook.getCurrent().selectedDiscoverSourceId).toBeNull();
    expect(hook.getCurrent().discoverEntries).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'sample.plugin', sourceId, version: '1.2.3', installable: true, warning: 'unreviewed' }),
        expect.objectContaining({ id: 'sample.plugin', sourceId: HAPPIER_PICKS_SOURCE_ID, version: '2.0.0', installable: true }),
    ]));
    expect(hook.getCurrent().executionMachineId).toBeNull();
    expect(hook.getCurrent().canRunDiscoverActions).toBe(false);
    expect(fixture.requests.some(request => request.path.startsWith('/v1/machines'))).toBe(false);
    await act(async () => { hook.getCurrent().setSelectedDiscoverSourceId(sourceId); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toHaveLength(1));
    expect(hook.getCurrent().discoverEntries[0]?.sourceId).toBe(sourceId);
    expect(fixture.mutations).toEqual([]);
});

it('keeps shown results while a search draft changes, submits the requested query, and clears an empty search', async () => {
    const { hook } = await setup('search');
    await browse(hook);
    const shown = hook.getCurrent().discoverEntries;
    await act(async () => { hook.getCurrent().setDiscoverSearchText('absent plugin'); });
    expect(hook.getCurrent().discoverEntries).toBe(shown);
    expect(hook.getCurrent().discoverStale).toBe(true);
    await act(async () => { hook.getCurrent().refreshDiscover(); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toEqual([]));
    expect(hook.getCurrent().discoverError).toBeNull();
    await act(async () => { hook.getCurrent().clearDiscoverSearch(); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toHaveLength(1));
    expect(hook.getCurrent().discoverSearchText).toBe('');
    expect(hook.getCurrent().discoverStale).toBe(false);
});

it('retains a known listing while refresh is pending, exposes the failed source, and recovers through Retry', async () => {
    const { hook, sourceId, fail, recover, hold } = await setup('outage');
    await browse(hook);
    const known = hook.getCurrent().discoverEntries;
    let release!: () => void;
    hold(new Promise<void>(resolve => { release = resolve; }));
    onTestFinished(() => { release(); });
    await act(async () => { hook.getCurrent().refreshDiscover(); });
    expect(hook.getCurrent().discoverEntries).toBe(known);
    fail();
    await act(async () => { release(); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverSourceStatuses).toContainEqual(expect.objectContaining({ id: sourceId, freshness: 'unavailable' })));
    expect(hook.getCurrent().discoverDiagnostics).toContainEqual(expect.objectContaining({ sourceId, code: 'unreachable' }));
    recover(); hold(null);
    await act(async () => { hook.getCurrent().refreshDiscover(); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toContainEqual(expect.objectContaining({ id: 'sample.plugin', sourceId })));
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverSourceStatuses).toContainEqual(expect.objectContaining({ id: sourceId, freshness: 'fresh' })));
});

it('keeps a withdrawn curated listing inspectable and exposes blocked listings separately from installable metadata', async () => {
    const { hook } = await setup('review', { curatedEntries: [
        { pluginId: 'withdrawn.plugin', title: 'Withdrawn', review: 'withdrawn' },
        { pluginId: 'blocked.plugin', title: 'Blocked', review: 'blocked' },
    ] });
    await browse(hook);
    expect(hook.getCurrent().discoverEntries).toContainEqual(expect.objectContaining({ id: 'withdrawn.plugin', warning: 'withdrawn', installable: false }));
    expect(hook.getCurrent().discoverNonInstallable).toContainEqual(expect.objectContaining({ pluginId: 'blocked.plugin', reason: 'notApproved' }));
    await act(async () => { hook.getCurrent().openDiscoverListing({ sourceId: HAPPIER_PICKS_SOURCE_ID, pluginId: 'withdrawn.plugin' }); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toHaveLength(1));
    expect(hook.getCurrent().discoverEntries[0]).toMatchObject({ id: 'withdrawn.plugin', sourceId: HAPPIER_PICKS_SOURCE_ID, installable: false });
});

function npmBoundary() {
    const packages = [
        createRegistryNpmPackageFixture({ packageName: '@sample/one', pluginId: 'sample.one', title: 'First Plugin', version: '1.0.0' }),
        createRegistryNpmPackageFixture({ packageName: '@sample/two', pluginId: 'sample.two', title: 'Second Plugin', version: '2.0.0' }),
    ];
    return async (url: string): Promise<Response | null> => {
        const parsed = new URL(url);
        if (parsed.origin !== 'https://registry.npmjs.org') return null;
        if (parsed.pathname === '/-/v1/search') {
            if (parsed.searchParams.get('text')?.includes('absent')) return Response.json({ total: 0, objects: [] });
            const exact = packages.find(candidate => parsed.searchParams.get('text')?.includes(candidate.name));
            const metadata = exact ?? packages[Number(parsed.searchParams.get('from') ?? '0')];
            return Response.json({ total: exact ? 1 : packages.length, objects: metadata ? [{ package: {
                name: metadata.name, version: metadata.version, publisher: { username: 'sample' },
            } }] : [] });
        }
        const metadata = packages.find(candidate => decodeURIComponent(parsed.pathname.slice(1)) === candidate.name);
        return metadata ? Response.json({ name: metadata.name, versions: { [metadata.version]: metadata }, 'dist-tags': { latest: metadata.version } }) : null;
    };
}

it('pages Community npm through the real format reader and clears its continuation when the query changes', async () => {
    const { hook, requests } = await setup('npm-paging', { handleExternalRequest: npmBoundary() });
    await act(async () => { hook.getCurrent().setActiveView('discover'); hook.getCurrent().setSelectedDiscoverSourceId(COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries, 'Community npm first page').toHaveLength(1));
    expect(hook.getCurrent().discoverEntries[0]).toMatchObject({ id: 'sample.one', version: '1.0.0', sourceId: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1 });
    expect(hook.getCurrent().discoverHasNextPage).toBe(true);
    await act(async () => { hook.getCurrent().loadMoreDiscover(); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries, 'Community npm continuation').toHaveLength(2));
    expect(hook.getCurrent().discoverEntries.map(entry => entry.id)).toEqual(['sample.one', 'sample.two']);
    expect(requests.some(url => new URL(url).searchParams.get('from') === '1')).toBe(true);
    await act(async () => { hook.getCurrent().setDiscoverSearchText('absent'); });
    await act(async () => { hook.getCurrent().refreshDiscover(); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toEqual([]));
    expect(hook.getCurrent().discoverHasNextPage).toBe(false);
});

it('retries only the failed source continuation and hides More when no healthy page remains', async () => {
    const npm = npmBoundary();
    let fail = true;
    const { sourceId, sourceUrl, requests } = await setup('npm-continuation-retry', {
        handleExternalRequest: async url => {
            if (fail && new URL(url).searchParams.get('from') === '1') return new Response(null, { status: 503 });
            return npm(url);
        },
    });
    const screen = await renderSettingsView(<AppPaneProvider><PluginSettingsHomeScreen /></AppPaneProvider>);
    const more = 'settings.plugins.marketplace.loadMore';
    const retry = 'settings.plugins.marketplace.discover.sources.retry';
    const entry = (pluginId: string) => `settings.plugins.marketplace.entry.${COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1}.${pluginId}`;
    await screen.pressByTestIdAsync('settings.plugins.management.view:discover');
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(`settings.plugins.marketplace.entry.${sourceId}.sample.plugin`)).not.toBeNull();
        expect(screen.findByTestId(entry('sample.one'))).not.toBeNull();
        expect(screen.findByTestId(more)).not.toBeNull();
    });

    await screen.pressByTestIdAsync(more);
    await waitForHomeGovernance(() => expect(screen.findByTestId(retry)).not.toBeNull());
    expect.soft(screen.findByTestId(more)).toBeNull();

    fail = false;
    requests.length = 0;
    await screen.pressByTestIdAsync(retry);
    await waitForHomeGovernance(() => {
        expect(requests.filter(url => new URL(url).pathname === '/-/v1/search')
            .map(url => new URL(url).searchParams.get('from'))).toEqual(['1']);
        expect(screen.findByTestId(entry('sample.two'))).not.toBeNull();
    });
    expect(requests).not.toContain(sourceUrl);
    expect(screen.findByTestId(entry('sample.one'))).not.toBeNull();
});

it('reports a Home connection failure retrying a continuation and recovers at its cursor', async () => {
    const npm = npmBoundary();
    let failSource = true;
    const { hook, fixture, requests } = await setup('npm-continuation-home-retry', {
        handleExternalRequest: async url => {
            if (failSource && new URL(url).searchParams.get('from') === '1') return new Response(null, { status: 503 });
            return npm(url);
        },
    });
    const npmSourceId = COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1;
    await browse(hook);
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toContainEqual(
        expect.objectContaining({ id: 'sample.one', sourceId: npmSourceId }),
    ));
    await act(async () => hook.getCurrent().loadMoreDiscover());
    await waitForHomeGovernance(() => expect(hook.getCurrent().resolveDiscoverRetry(npmSourceId)).toBeDefined());

    const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');
    const { storage } = await import('@/sync/domains/state/storage');
    const { readHeldAccountSettings } = await import('@/sync/domains/settings/actionsSettings');
    const settingsScope = storage.getState().settingsScope!;
    const home = new URL(fixture.home.serverUrl).origin;
    let settingsReadFailed = false;
    const disconnectHome = pushRuntimeFetchOverlay(next => async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === home && url.pathname === '/v2/account/settings') {
            settingsReadFailed = true;
            throw new TypeError('Failed to fetch');
        }
        return next(input, init);
    });
    try {
        await act(async () => {
            const retry = hook.getCurrent().resolveDiscoverRetry(npmSourceId)!;
            storage.setState({ settingsScope: null });
            try {
                // An uncached policy read must reach Home during admission.
                expect(readHeldAccountSettings(settingsScope)).toBeNull();
                await Promise.allSettled([retry()]);
            } finally {
                storage.setState({ settingsScope });
            }
        });
        expect(settingsReadFailed).toBe(true);
        expect(hook.getCurrent().discoverError).toBeTruthy();
        expect(hook.getCurrent().discoverEntries).toContainEqual(expect.objectContaining({ id: 'sample.one' }));
        expect(hook.getCurrent().resolveDiscoverRetry(npmSourceId)).toBeDefined();
    } finally {
        disconnectHome();
    }

    failSource = false;
    requests.length = 0;
    await act(async () => { await hook.getCurrent().resolveDiscoverRetry(npmSourceId)!(); });
    expect(hook.getCurrent().discoverError).toBeNull();
    expect(hook.getCurrent().discoverEntries).toContainEqual(expect.objectContaining({ id: 'sample.two' }));
    expect(requests.filter(url => new URL(url).pathname === '/-/v1/search')
        .map(url => new URL(url).searchParams.get('from'))).toEqual(['1']);
});

it('settles the latest selected source while an earlier catalog response is still pending', async () => {
    const { hook, sourceId, hold } = await setup('source-race', { handleExternalRequest: npmBoundary() });
    let release!: () => void;
    hold(new Promise<void>(resolve => { release = resolve; }));
    onTestFinished(() => { release(); });
    await act(async () => { hook.getCurrent().setActiveView('discover'); hook.getCurrent().setSelectedDiscoverSourceId(sourceId); });
    await act(async () => { hook.getCurrent().setSelectedDiscoverSourceId(COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().discoverEntries).toHaveLength(1));
    expect(hook.getCurrent().discoverEntries[0]?.sourceId).toBe(COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1);
    await act(async () => { release(); });
    expect(hook.getCurrent().selectedDiscoverSourceId).toBe(COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1);
    expect(hook.getCurrent().discoverEntries[0]?.sourceId).toBe(COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1);
});

it('renders current registry listings and a single polite status region through the Plugins page', async () => {
    const { sourceId } = await setup('screen');
    const screen = await renderSettingsView(<AppPaneProvider><PluginSettingsHomeScreen /></AppPaneProvider>);
    await act(async () => { screen.pressByTestId('settings.plugins.management.view:discover'); });
    await waitForHomeGovernance(() => expect(screen.findByTestId(`settings.plugins.marketplace.entry.${sourceId}.sample.plugin`)).not.toBeNull());
    const status = screen.findHostByTestId('settings.plugins.marketplace.discover.status');
    expect(status).not.toBeNull();
    expect(status?.findAll(node => typeof node.type === 'string' && node.props.accessibilityLiveRegion === 'polite')).toHaveLength(1);
    expect(screen.getTextContent()).toContain('Sample Plugin');
    expect(screen.findByTestId('settings.plugins.marketplace.discover-filter-open')).not.toBeNull();
    const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
    const { storage } = await import('@/sync/domains/state/storage');
    const scope = storage.getState().profileScope!;
    const target = { column: 'store', ...scope };
    await act(async () => {
        expect(await invokeScopeAction('settings.column.filter.set', { ...target,
            filters: { source: { include: [], exclude: [sourceId] } } })).toEqual({ ok: true });
    });
    expect(screen.findByTestId(`settings.plugins.marketplace.entry.${sourceId}.sample.plugin`)).toBeNull();
    await act(async () => { expect(await invokeScopeAction('settings.column.filter.clear', target)).toEqual({ ok: true }); });
    expect(screen.findByTestId(`settings.plugins.marketplace.entry.${sourceId}.sample.plugin`)).not.toBeNull();
    const search = screen.findAll(node => node.props.testID === 'settings.plugins.marketplace.search'
        && typeof node.props.onChangeText === 'function')[0];
    expect(search).toBeDefined();
    await act(async () => { search!.props.onChangeText('absent'); });
    // Typing is a draft: the current result remains until the real submit path runs.
    expect(screen.findByTestId(`settings.plugins.marketplace.entry.${sourceId}.sample.plugin`)).not.toBeNull();
    const submittedSearch = screen.findAll(node => node.props.testID === 'settings.plugins.marketplace.search'
        && typeof node.props.onSubmitEditing === 'function')[0];
    await act(async () => { submittedSearch!.props.onSubmitEditing(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId(`settings.plugins.marketplace.entry.${sourceId}.sample.plugin`)).toBeNull());
    // The loading view also has no rows; Clear belongs to the settled no-match
    // result, so wait for that actual recovery control before pressing it.
    await waitForHomeGovernance(() => expect(screen.findByTestId('settings.plugins.marketplace.discover.clearSearch')).not.toBeNull());
    await act(async () => { screen.pressByTestId('settings.plugins.marketplace.discover.clearSearch'); });
    await waitForHomeGovernance(() => expect(screen.findByTestId(`settings.plugins.marketplace.entry.${sourceId}.sample.plugin`)).not.toBeNull());
});

it.each(['catalog', 'npm'] as const)('retries the selected Browse listing after a %s registry outage', async registry => {
    const npm = npmBoundary();
    let npmUnavailable = false;
    const { sourceId, fail, recover } = await setupCatalog(`browse-detail-retry-${registry}`, {
        handleExternalRequest: async url => {
            if (registry !== 'npm') return null;
            if (npmUnavailable && decodeURIComponent(new URL(url).pathname) === '/@sample/one') {
                return new Response(null, { status: 503 });
            }
            return npm(url);
        },
    });
    discoveryRoute.pathname = '/plugins';
    const restoreWindow = vi.spyOn((await import('react-native')).Dimensions, 'get')
        .mockReturnValue({ width: 1440, height: 900, scale: 2, fontScale: 1 });
    onTestFinished(() => {
        discoveryRoute.pathname = '/';
        discoveryRoute.reset?.();
        restoreWindow.mockRestore();
    });
    const reads = observeRegistryReads();
    const listing = registry === 'npm'
        ? { sourceId: COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, itemId: '@sample/one', version: '1.0.0' }
        : { sourceId, itemId: 'sample.plugin', version: '1.2.3' };
    const pluginId = registry === 'npm' ? 'sample.one' : 'sample.plugin';
    const title = registry === 'npm' ? 'First Plugin' : 'Sample Plugin';
    const row = `settings.plugins.marketplace.entry.${listing.sourceId}.${pluginId}`;
    const screen = await renderSettingsView(<AppPaneProvider><PluginSettingsHomeScreen /></AppPaneProvider>);
    await screen.pressByTestIdAsync('settings.plugins.management.view:discover');
    await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
    const query = registry === 'npm' ? '@sample/one' : 'Sample Plugin';
    const search = (handler: 'onChangeText' | 'onSubmitEditing') => screen.findAll(node =>
        node.props.testID === 'settings.plugins.marketplace.search' && typeof node.props[handler] === 'function')[0]!;
    await act(async () => { search('onChangeText').props.onChangeText(query); });
    await act(async () => { search('onSubmitEditing').props.onSubmitEditing(); });
    await waitForHomeGovernance(() => {
        expect(reads).toContainEqual({ action: 'registries.items.list', input: expect.objectContaining({
            query,
        }) });
        expect(screen.findByTestId(row)).not.toBeNull();
    });

    if (registry === 'npm') npmUnavailable = true;
    else fail();
    const listsBeforeOpen = reads.filter(read => read.action === 'registries.items.list').length;
    await screen.pressByTestIdAsync(row);
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const missing = () => screen.findAll(node => node.type === SurfaceStateCard
        && node.props.testID === 'settings.plugins.listing.missing')[0];
    await waitForHomeGovernance(() => expect(missing()).not.toBeNull());
    expect(reads.filter(read => read.action === 'registries.items.read')).toEqual([
        { action: 'registries.items.read', input: { kind: 'plugin', ...listing } },
    ]);
    expect.soft(missing()?.props.kind).toBe('error');
    expect.soft(screen.getTextContent()).toContain('errors.networkError');
    expect(missing()?.props.action?.label).toBe('common.retry');

    npmUnavailable = false;
    recover();
    await screen.pressByTestIdAsync('settings.plugins.listing.missing-action');
    await waitForHomeGovernance(() => {
        expect(missing()).toBeUndefined();
        expect(screen.findAll(node => node.props.testID === 'settings.plugins.listing.header'
            && node.props.title === title).length).toBeGreaterThan(0);
    });
    expect(reads.filter(read => read.action === 'registries.items.read')).toEqual([
        { action: 'registries.items.read', input: { kind: 'plugin', ...listing } },
        { action: 'registries.items.read', input: { kind: 'plugin', ...listing } },
    ]);
    expect(reads.filter(read => read.action === 'registries.items.list')).toHaveLength(listsBeforeOpen);
    expect(screen.findByTestId(row)).not.toBeNull();
    await screen.unmount();
});

it.each([true, false])('opens the missing DuckDB management link with a Store listing or recovery (listed=%s)', async listed => {
    const pluginId = 'happier.database.duckdb';
    const { fixture } = await setupCatalog(`duckdb-detail-${listed}`, {
        curatedEntries: listed ? [{ pluginId, title: 'DuckDB', review: 'approved' }] : [],
    });
    discoveryRoute.params = { name: 'DuckDB' };
    onTestFinished(() => { discoveryRoute.params = {}; });
    const screen = await renderSettingsView(<AppPaneProvider><PluginDetailScreen pluginId={pluginId} /></AppPaneProvider>);
    const recovery = 'settings.plugins.detail.readOnlySnapshot';
    if (listed) {
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings.plugins.listing.install')).not.toBeNull());
    } else {
        await waitForHomeGovernance(() => expect(screen.findByTestId(recovery)).not.toBeNull());
        expect(screen.findByTestId('settings.plugins.listing.install')).toBeNull();
    }
    expect(screen.getTextContent()).toContain('DuckDB');
    expect(fixture.mutations).toEqual([]);
    await screen.unmount();
});

it('reads a source-qualified listing page without installing or writing Account state', async () => {
    const { fixture, sourceId } = await setup('listing');
    const screen = await renderSettingsView(<AppPaneProvider><PluginListingScreen sourceId={sourceId} pluginId="sample.plugin" /></AppPaneProvider>);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Sample Plugin'));
    expect(screen.getTextContent()).toContain('1.2.3');
    expect(fixture.mutations).toEqual([]);
    expect(fixture.requests.some(request => request.path.startsWith('/v1/machines'))).toBe(false);
});

it('names what a vendor listing uses and its declared repository in the consent, with folder and ref in the facts', async () => {
    const source = BUILT_IN_REGISTRY_SOURCES_V1.find(source => source.id === 'builtin:claude-plugins');
    if (!source || !('url' in source)) throw new Error('Missing vendor registry source');
    // The real claude-marketplace reader parses these entries; the listing must keep what the vendor declared.
    await setupCatalog('store-vendor-pin', { handleExternalRequest: async url => url === source.url
        ? Response.json({ plugins: [
            { name: 'review-tools', source: { source: 'github', repo: 'acme/review-tools', path: 'plugins/review', ref: 'v2.1.0' },
                skills: ['./skills/review', './skills/summarize'], mcpServers: { tracker: { url: 'https://mcp.acme.test' } } },
            { name: 'lint-tools', source: { source: 'github', repo: 'acme/lint-tools' }, skills: ['./skills/lint'] },
            // In the marketplace's own repository: it follows the marketplace's default branch, which pins nothing.
            { name: 'docs-tools', source: './plugins/docs', skills: ['./skills/docs'] },
        ] }) : null });
    const { StoreListingBody } = await import('@/components/store/StoreListing');
    const renderVendorListing = (itemId: string) => renderSettingsView(<AppPaneProvider><StoreListingBody reference={{
        type: 'registryItem', kind: 'plugin', sourceId: source.id, itemId,
    }} presentation="pane" onClose={() => {}} /></AppPaneProvider>);
    const pinned = await renderVendorListing('review-tools');
    await waitForHomeGovernance(() => expect(pinned.findByTestId('settings.plugins.listing.consent')).not.toBeNull());
    const consent = pinned.findByTestId('settings.plugins.listing.consent')!.props.children;
    const consentText = (Array.isArray(consent) ? consent : [consent]).join('');
    // Beside Install & Trust: where the code comes from and what it uses (this file's text mock drops params; the
    // worded values are asserted in PluginListingScreen.test.tsx).
    expect(consentText).toContain('settingsPlugins.surfaces.listingUsesFrom');
    // The same declared coordinate reads in the published facts.
    // Read the fact row itself (the Item carrying `detail`), not one of its host nodes.
    const declared = (testID: string) => pinned.root.findAll(node => node.props.testID === testID
        && typeof node.props.detail === 'string')[0]?.props.detail;
    expect(declared('settings.plugins.listing.declaredFolder')).toBe('plugins/review');
    expect(declared('settings.plugins.listing.declaredRef')).toBe('v2.1.0');
    await pinned.unmount();
    // A vendor entry that declares no ref keeps that fact absent rather than inventing one.
    const unpinned = await renderVendorListing('lint-tools');
    await waitForHomeGovernance(() => expect(unpinned.findByTestId('settings.plugins.listing.consent')).not.toBeNull());
    expect(unpinned.findByTestId('settings.plugins.listing.declaredRef')).toBeNull();
    expect(unpinned.findByTestId('settings.plugins.listing.declaredFolder')).toBeNull();
    await unpinned.unmount();
    // A plugin inside the marketplace repository follows its default branch (the reader's HEAD): a folder, no pin.
    const followsDefault = await renderVendorListing('docs-tools');
    await waitForHomeGovernance(() => expect(followsDefault.findByTestId('settings.plugins.listing.consent')).not.toBeNull());
    expect(followsDefault.root.findAll(node => node.props.testID === 'settings.plugins.listing.declaredFolder'
        && typeof node.props.detail === 'string')[0]?.props.detail).toBe('plugins/docs');
    expect(followsDefault.findByTestId('settings.plugins.listing.declaredRef')).toBeNull();
    await followsDefault.unmount();
});

it('shows a vendor suggestion before install without Use or an agent command, writing nothing', async () => {
    const source = BUILT_IN_REGISTRY_SOURCES_V1.find(source => source.id === 'builtin:claude-plugins');
    if (!source || !('url' in source)) throw new Error('Missing vendor registry source');
    const suggestion = { id: 'triage', title: 'Triage new issues', description: 'Find the cause and open a draft pull request.', definition: {
        version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'triage', input: [], result: { kind: 'text' }, document: {
            text: 'Find the cause of the new issue.', references: [], attachments: [],
        } }],
    } };
    const { fixture } = await setupCatalog('store-workflow-use', { handleExternalRequest: async url => url === source.url
        ? Response.json({ plugins: [{ name: 'triage-tools', source: './plugins/triage-tools',
            extensions: { 'dev.happier': { suggestedAutomations: [suggestion] } },
        }] }) : null });
    const { StoreListingBody } = await import('@/components/store/StoreListing');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { readCurrentUiContextActionReader } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
    const screen = await renderMountedCurrentUiContext(<StoreListingBody reference={{
        type: 'registryItem', kind: 'plugin', sourceId: source.id, itemId: 'triage-tools',
    }} presentation="pane" onClose={() => {}} />);
    // Before install the suggestion reads "After you install": no Use and no mounted agent command can open a
    // runnable draft for an MCP server that is not installed yet (lab ideas-1118-platform scene 2).
    const rowId = 'settings.plugins.listing.suggestedAutomation.triage';
    await waitForHomeGovernance(() => expect(screen.findByTestId(rowId)).not.toBeNull());
    expect(screen.root.findAll(node => node.props.testID === rowId && typeof node.props.detail === 'string')[0]?.props.detail)
        .toBe('settingsPlugins.surfaces.suggestedAutomationAfterInstall');
    expect(screen.findByTestId(`${rowId}.use`)).toBeNull();
    const port = readCurrentUiContextActionReader({ surface: 'agent' });
    expect(port?.readCurrentUiContext()?.commands.some(command => command.title.includes(suggestion.title)) ?? false).toBe(false);
    expect(fixture.boundary.list()).toEqual([]);
    expect(fixture.mutations).toEqual([]);
    expect(fixture.settingsWrites()).toBe(0);
    await screen.unmount();
});

it('announces the real pending catalog once and renders its source failure outside the live region', async () => {
    const { sourceId, hold, fail } = await setup('screen-pending');
    let release!: () => void;
    hold(new Promise<void>(resolve => { release = resolve; }));
    onTestFinished(() => { release(); });
    const screen = await renderSettingsView(<AppPaneProvider><PluginSettingsHomeScreen /></AppPaneProvider>);
    await act(async () => { screen.pressByTestId('settings.plugins.management.view:discover'); });
    await waitForHomeGovernance(() => {
        const status = screen.findHostByTestId('settings.plugins.marketplace.discover.status');
        expect(status?.findAll(node => typeof node.type === 'string' && node.props.accessibilityLiveRegion === 'polite')).toHaveLength(1);
    });
    fail();
    await act(async () => { release(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('settings.plugins.marketplace.discover.sources')).not.toBeNull());
    expect(screen.getTextContent()).not.toContain('HTTP 503');
});

it('previews a Git link before Review and installs only from Review (Add from GitHub)', async () => {
    await setupCatalog('git-preview');
    const preview = {
        ok: true as const, source: { locator: 'https://github.com/acme/tools' }, resolvedCommit: 'a'.repeat(40),
        release: { kind: 'stableRelease' as const, tag: 'v1.4.0' },
        summary: { sourceId: 'git-preview', kind: 'plugin' as const, itemId: 'acme.tools', title: 'Acme tools',
            vendorPlugin: { contentCounts: { skills: 8, mcpServers: 1 }, notImported: { commands: 3 } } },
    };
    // The host's preview and install capabilities are the dialog's contract; their Actions are covered by their owners.
    let finishPreview: (() => void) | null = null;
    const review = vi.fn(async (accept: () => void) => { accept(); });
    const onPreviewGit = vi.fn(() => new Promise<{ kind: 'preview'; preview: typeof preview; review: typeof review }>((resolve) => {
        finishPreview = () => resolve({ kind: 'preview', preview, review });
    }));
    const screen = await renderAddDialog({ onPreviewGit });
    const gitTab = screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith(':mode:git'))[0];
    await screen.pressByTestIdAsync(gitTab!.props.testID);
    await waitForHomeGovernance(() => expect(screen.findByTestId('plugins.add.git.url')).not.toBeNull());
    await act(async () => { screen.changeTextByTestId('plugins.add.git.url', 'https://github.com/acme/tools'); });
    expect(screen.findByTestId('plugins.add.git.review')?.props.disabled).toBe(true);
    await screen.pressByTestIdAsync('plugins.add.git.preview');
    // While it reads, the dialog says so.
    await waitForHomeGovernance(() => expect(screen.findByTestId('plugins.add.git.previewReading')).not.toBeNull());
    // Looking at Browse meanwhile loses neither the link nor what Preview finds.
    const mode = (key: string) => screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.endsWith(`:mode:${key}`))[0]!;
    await screen.pressByTestIdAsync(mode('catalog').props.testID);
    expect(screen.findByTestId('plugins.add.git.url')).toBeNull();
    await act(async () => { finishPreview?.(); });
    await screen.pressByTestIdAsync(mode('git').props.testID);
    expect(screen.findByTestId('plugins.add.git.url')?.props.value).toBe('https://github.com/acme/tools');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plugins.add.git.previewSummary')).not.toBeNull());
    expect(screen.findByTestId('plugins.add.git.previewReading')).toBeNull();
    expect(onPreviewGit).toHaveBeenCalledExactlyOnceWith({ locator: 'https://github.com/acme/tools' });
    expect(review).not.toHaveBeenCalled();
    const text = screen.getTextContent();
    expect(text).toContain('Acme tools');
    // Where it resolves: the repository, then its release and the short commit it would install.
    const header = screen.findAll(node => node.props.testID === 'plugins.add.git.previewHeader' && node.props.facts !== undefined)[0];
    expect(header?.props.facts).toMatchObject({ source: { label: 'acme/tools' } });
    expect(header?.props.facts.extra).toHaveLength(2);
    // What it contains, in the catalog's own counts (the shared Store facts formatter), beside what is left out.
    expect(screen.findByTestId('plugins.add.git.contents')).not.toBeNull();
    expect(screen.findByTestId('plugins.add.git.notImported')).not.toBeNull();
    // The one primary, Review, stands in the dialog's pinned footer, never in the body (flow-sheet anatomy).
    expect(screen.findByTestId('plugins.add.git.footer')?.findAll(node => node.props.testID === 'plugins.add.git.review').length)
        .toBeGreaterThan(0);
    await screen.pressByTestIdAsync('plugins.add.git.review');
    expect(review).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
    await screen.unmount();
});

it('sends a withdrawn listing back to Browse', async () => {
    const { sourceId } = await setupCatalog('browse-detail-withdrawn-source');
    discoveryRoute.pathname = '/plugins';
    const restoreWindow = vi.spyOn((await import('react-native')).Dimensions, 'get')
        .mockReturnValue({ width: 1440, height: 900, scale: 2, fontScale: 1 });
    onTestFinished(() => {
        discoveryRoute.pathname = '/';
        discoveryRoute.reset?.();
        restoreWindow.mockRestore();
    });
    const row = `settings.plugins.marketplace.entry.${sourceId}.sample.plugin`;
    const screen = await renderSettingsView(<AppPaneProvider><PluginSettingsHomeScreen /></AppPaneProvider>);
    const { useRegistrySourceMutations } = await import('@/registries/useRegistrySourceMutations');
    const mutation = await renderHook(() => useRegistrySourceMutations());
    await screen.pressByTestIdAsync('settings.plugins.management.view:discover');
    await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
    await screen.pressByTestIdAsync(row);
    await waitForHomeGovernance(() => expect(screen.findAll(node => node.props.testID === 'settings.plugins.listing.header'
        && node.props.title === 'Sample Plugin').length).toBeGreaterThan(0));
    await waitForHomeGovernance(() => expect(mutation.getCurrent().ready).toBe(true));
    await act(async () => { await mutation.getCurrent().update({ sourceId, enabled: false }); });
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const missing = () => screen.findAll(node => node.type === SurfaceStateCard
        && node.props.testID === 'settings.plugins.listing.missing')[0];
    await waitForHomeGovernance(() => expect(missing()).not.toBeNull());
    expect(missing()?.props.action?.label).toBe('settingsPlugins.catalog.browse');
});
