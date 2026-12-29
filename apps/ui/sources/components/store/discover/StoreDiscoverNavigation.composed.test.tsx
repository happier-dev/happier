import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { act, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';

const officialCatalogUrl = 'https://api.happier.dev/v1/community-index/catalog.json';
const NativeExpoLocalParams = React.createContext<Record<string, string> | null>(null);

/** A real history under the router boundary: push adds an entry, back pops it, setParams edits the current one. */
const nav = vi.hoisted(() => {
  type Entry = { pathname: string; params: Record<string, string> };
  const stack: Entry[] = [{ pathname: '/plugins', params: {} }];
  const listeners = new Set<() => void>();
  let version = 0;
  let deferredBrowserBack: (() => void) | null = null;
  let queueBrowserBack = false;
  const resetOverrides = { current: () => {} };
  const notify = () => {
    version += 1;
    // The router mock layers setParams over the route; the history is the one source, so drop the layer and re-read it.
    resetOverrides.current();
    for (const listener of listeners) listener();
  };
  const parse = (href: unknown): Entry => {
    if (typeof href === 'string') {
      const [pathname = '', query = ''] = href.split('?');
      return {
        pathname,
        params: Object.fromEntries(new URLSearchParams(query)),
      };
    }
    const { pathname, params } = href as {
      pathname: string;
      params?: Record<string, string>;
    };
    return { pathname, params: { ...params } };
  };
  const back = () => {
    if (stack.length > 1) stack.pop();
    notify();
  };
  return {
    stack,
    /** What the page publishes to its native bar, newest last. */
    stackOptions: [] as unknown[],
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
    top: () => stack[stack.length - 1]!,
    reset: () => {
      deferredBrowserBack = null;
      queueBrowserBack = false;
      stack.splice(0, stack.length, { pathname: '/plugins', params: {} });
      notify();
    },
    push: (href: unknown) => {
      stack.push(parse(href));
      notify();
    },
    replace: (href: unknown) => {
      stack[stack.length - 1] = parse(href);
      notify();
    },
    back: () => {
      if (queueBrowserBack) deferredBrowserBack = back;
      else back();
    },
    deferBrowserBack: () => { queueBrowserBack = true; },
    flushBrowserBack: () => {
      queueBrowserBack = false;
      deferredBrowserBack?.();
      deferredBrowserBack = null;
    },
    setParams: (value: Record<string, string | undefined>) => {
      const top = stack[stack.length - 1]!;
      for (const [key, next] of Object.entries(value)) {
        if (next === undefined) delete top.params[key];
        else top.params[key] = next;
      }
      notify();
    },
    setDirectoryParams: (value: Record<string, unknown>) => {
      for (const [key, next] of Object.entries(value)) {
        if (next === undefined) delete stack[0]!.params[key];
        else stack[0]!.params[key] = String(next);
      }
      notify();
    },
    resetOverrides,
  };
});

installPromptRegistriesCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const { createCapturingFlatListMock, createCapturingSectionListMock } = await import('@/dev/testkit/mocks/virtualizedList');
    // The host renderer has no OS list viewport; mount the real Collection rows for catalog presses.
    return createReactNativeWebMock({
      ...createCapturingFlatListMock({ renderItems: true }).module,
      ...createCapturingSectionListMock({ renderItems: true }).module,
    });
  },
  storage: (original) => original(),
  router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const mock = createExpoRouterMock({
      pathname: () => nav.top().pathname,
      params: () => nav.top().params,
      router: {
        push: nav.push,
        replace: nav.replace,
        back: nav.back,
        setParams: nav.setParams,
        canGoBack: () => nav.stack.length > 1,
      },
      stackOptionsCapture: {
        record: (options) => { nav.stackOptions.push(typeof options === 'function' ? options() : options); },
        reset: () => { nav.stackOptions.length = 0; },
        getRaw: () => (nav.stackOptions.at(-1) ?? null) as never,
        getResolved: () => (nav.stackOptions.at(-1) ?? null) as never,
      },
    });
    nav.resetOverrides.current = mock.resetParams;
    return {
      ...mock.module,
      useLocalSearchParams: () => {
        const sceneParams = React.useContext(NativeExpoLocalParams);
        const fallback = mock.module.useLocalSearchParams();
        return sceneParams ?? fallback;
      },
    };
  },
});
vi.mock('expo-router/build/react-navigation/native/index', async () =>
  (
    await import('@/dev/testkit/mocks/reactNavigation')
  ).createReactNavigationNativeMock(),
);
const detailsPane = vi.hoisted(() => ({ available: true }));
vi.mock('@/components/appShell/panes/details/detailsPaneAvailability', () => ({
  useDetailsPaneAvailable: () => detailsPane.available,
}));

const { MarketplaceIndexSourceSnapshotV1Schema, DEFAULT_CURATED_MARKETPLACE_SOURCE_URL, deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
const {
  COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, COMMUNITY_INDEX_HTTP_PATH_V1,
  HAPPIER_COMMUNITY_SOURCE_ID, HAPPIER_PICKS_SOURCE_ID, communityIndexListingUrlV1,
  freezeRegistryWorkflowV1,
} = await import('@happier-dev/protocol/registries');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
const { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } =
  await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
const { getProviderCatalogSnapshot } = await import('@/sync/store/settings/providerCatalogSnapshot');
const { useRegistrySources } = await import('@/registries/useRegistrySources');
const { createPlainPromptLibraryCatalogHomeFixture } =
  await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } =
  await import('@/dev/testkit/harness/homeGovernanceHarness');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { StoreScreen } = await import('../StoreScreen');
const { StoreListingRoute, useStoreListingSelection } = await import('../StoreListing');
const { StoreDiscoverPage } = await import('./StoreDiscoverPages');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');

function Harness(props: Readonly<{ nativeListing?: boolean; nativeListingReady?: boolean; retainedDirectory?: boolean; retainedNativeDirectory?: boolean }> = {}): React.ReactElement {
  React.useSyncExternalStore(nav.subscribe, nav.version, nav.version);
  const selection = useStoreListingSelection();
  return (
    <>
      {props.retainedDirectory ? <DestinationInstanceHost tabId="store-directory"
        ref={{ kind: 'plugins', params: nav.stack[0]!.params }} pathname="/plugins"
        focused={nav.stack.length === 1} visible={nav.stack.length === 1}
        navigation={{ push: nav.push, pushRetainingCurrent: nav.push, replace: nav.push, back: nav.back, setParams: nav.setDirectoryParams }}>
        <StoreScreen />
      </DestinationInstanceHost> : null}
      {props.retainedNativeDirectory ? <NativeExpoLocalParams.Provider value={nav.stack[0]!.params}>
        <PluginSurfaceFocusEligibilityProvider active={nav.stack.length === 1}>
          <StoreScreen />
        </PluginSurfaceFocusEligibilityProvider>
      </NativeExpoLocalParams.Provider> : null}
      {/* The Store's listing route is its own screen; the body behind it is covered by the listing tests. */}
      {nav.top().pathname.endsWith('/plugins/listing') ? (
        props.nativeListing && props.nativeListingReady !== false ? <StoreListingRoute /> : <React.Fragment key="listing">
          {React.createElement('View', { testID: 'route.listing' })}
        </React.Fragment>
      ) : (
        props.retainedDirectory || props.retainedNativeDirectory ? null : <StoreScreen />
      )}
      {React.createElement('View', {
        testID: 'route.selection',
        accessibilityLabel: selection ? JSON.stringify(selection) : '',
      })}
    </>
  );
}

/** The job cards lay out from a measured width; a test renderer has no layout pass, so it reports one. */
const measureCards = async (screen: Awaited<ReturnType<typeof renderScreen>>, stageTestID: string) => {
  await waitForHomeGovernance(() => expect(screen.findAllHostsByTestId(stageTestID).length).toBeGreaterThan(0));
  await act(async () => {
    screen.findHostByTestId(stageTestID)!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 600 } } });
  });
};
const press = async (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) => {
    try {
        await waitForHomeGovernance(() => expect(screen.findAllByTestId(testID).length).toBeGreaterThan(0));
    } catch (error) {
        const ids = [...new Set(screen.findAll(node => typeof node.props?.testID === 'string' && node.props.testID.startsWith('store.')).map(node => String(node.props.testID)))];
        throw new Error(`no ${testID}; saw ${ids.join(', ')}; text=${screen.getTextContent().slice(0, 400)}`, { cause: error });
    }
    await act(async () => { screen.pressByTestId(testID); });
};

let fixtureSequence = 0;
async function renderDiscoverWithOneJob(options?: { view: string; focused: boolean; visible: boolean; distinctJobChoices?: boolean; featured?: boolean; curatedUnavailable?: boolean; unusedApp?: boolean; communityFollowing?: boolean; holdCurated?: Promise<void>; retainedNativeDirectory?: boolean }, withFailures = false, allHealthy = false) {
  // A skill choice from another admitted Registry: the curated catalog only points at it.
  const reference = {
    type: 'registryItem' as const,
    kind: 'skill' as const,
    sourceId: 'builtin:skills-sh',
    itemId: 'fixture/skills/review',
  };
  const catalog = MarketplaceIndexSourceSnapshotV1Schema.parse({
    source: { id: HAPPIER_PICKS_SOURCE_ID, title: 'Picks', kind: 'curated', sourceUrl: DEFAULT_CURATED_MARKETPLACE_SOURCE_URL },
    freshness: { state: 'fresh', fetchedAtMs: 1 },
    entries: [],
    diagnostics: [],
    discovery: {
      ...(options?.featured ? { featured: { item: 'review-skill', reason: 'Works with Reviews' } } : {}),
      items: [{ id: 'review-skill', title: 'Review skill', reference, ...(options?.featured ? { description: 'Reviews a change' } : {}) },
        ...(options?.unusedApp ? [{ id: 'unused-app', title: 'Unused app', reference: {
          type: 'registryItem' as const, kind: 'app' as const, sourceId: 'builtin:compose-catalog', itemId: 'unused-app',
        } }] : [])],
      categories: [{ id: 'reviews', title: 'Reviews', items: ['review-skill'] }],
      jobs: [
        {
          id: 'review',
          title: 'Review code',
          description: 'Get a second pair of eyes on a change',
          glyph: 'fcGlobe',
          groups: [{ title: 'Choices', items: ['review-skill'] }],
        },
      ],
    },
  });
  const catalogReads: string[] = [];
  const itemReads: string[] = [];
  let followingReads = 0;
  const failureProbe = { failing: !allHealthy };
  const homeUrl = `https://store-discover-navigation-${++fixtureSequence}.test`;
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(
    homeUrl,
    { key: 'registry-sources', value: { v: 2, sources: [
      ...(options?.communityFollowing ? [{ id: 'community-following', title: 'Following Index', format: 'happier-catalog' as const,
        kinds: ['asset' as const], url: new URL(COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, homeUrl).href, enabled: true, addedAt: 1 }] : []),
      ...(withFailures ? [
        { id: deriveMarketplaceSourceId('https://healthy-catalog.test/catalog.json'), title: 'Healthy catalog', format: 'happier-catalog', kinds: ['plugin', 'agent'],
          url: 'https://healthy-catalog.test/catalog.json', enabled: true, addedAt: 1 },
        { id: deriveMarketplaceSourceId('https://failure-catalog.test/catalog.json'), title: 'Failure probe', format: 'happier-catalog', kinds: ['plugin', 'agent'],
          url: 'https://failure-catalog.test/catalog.json', enabled: true, addedAt: 1 },
      ] as const : []),
    ], disabledSourceIds: [] } },
    'updated',
    {
      serverFeatures: options?.communityFollowing
        ? createRootLayoutFeaturesResponse({ features: { communityIndex: { enabled: true } } })
        : undefined,
      handleRequest: async path => {
        if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)
          return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } });
        if (options?.communityFollowing && path === `${COMMUNITY_INDEX_HTTP_PATH_V1}/following`) {
          followingReads += 1;
          return Response.json({ listings: [{
            sourceId: 'community-following', kind: 'asset', itemId: 'nightly-triage', title: 'Nightly Triage', version: '2',
            publisher: { name: 'Ana Ruiz', accountId: 'creator-ana' }, assetPackMetadata: { itemType: 'sticker', itemCount: 1 },
          }] });
        }
        return null;
      },
      handleExternalRequest: async (url) => {
        if (url !== DEFAULT_CURATED_MARKETPLACE_SOURCE_URL && !withFailures) {
          // Mark resolution now follows the reference into its native Registry. This fixture keeps that item unavailable.
          itemReads.push(url);
          return new Response(null, { status: 503 });
        }
        catalogReads.push(url);
        if (withFailures) {
          const snapshot = () => MarketplaceIndexSourceSnapshotV1Schema.parse({ ...catalog,
            ...(options?.distinctJobChoices ? { discovery: { ...catalog.discovery,
              items: catalog.discovery!.items.map(item => ({ ...item,
                reference: { ...item.reference, itemId: `${new URL(url).hostname}/skills/review` },
              })),
            } } : {}),
            source: { id: deriveMarketplaceSourceId(url), title: new URL(url).hostname, kind: 'user', sourceUrl: url } });
          if (new URL(url).hostname === 'healthy-catalog.test') return Response.json(snapshot());
          if (new URL(url).hostname === 'failure-catalog.test') return failureProbe.failing
            ? new Response(null, { status: 503 }) : Response.json(snapshot());
          return new Response(null, { status: 503 });
        }
        if (url === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL && options?.holdCurated) await options.holdCurated;
        if (url === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL) return options?.curatedUnavailable ? new Response(null, { status: 503 }) : Response.json(catalog);
        throw new Error(`Discover must read only the admitted curated catalog: ${url}`);
      },
    },
  );
  onTestFinished(async () => {
    await standardCleanup();
    await fixture.dispose();
    nav.reset();
  });
  await fixture.hydrateAccountSettings();
  nav.reset();
  if (options) nav.setParams({ view: options.view, job: 'review', category: 'reviews' });
  // A retained page may already have admitted source descriptors. Await that
  // real owner so a hidden-read assertion cannot pass just before cold setup settles.
  let sourcesReady = false;
  function SourceReadiness() { sourcesReady = useRegistrySources(undefined).hasValue; return null; }
  const tree = (focused = true, visible = true) => <NavigationContext.Provider value={createNavigationPropMock({ isFocused: () => focused })}>
    {options ? <SourceReadiness /> : null}
    <PluginSurfaceFocusEligibilityProvider active={focused} presentationActive={visible}>
      <AppPaneProvider><Harness retainedNativeDirectory={options?.retainedNativeDirectory} /></AppPaneProvider>
    </PluginSurfaceFocusEligibilityProvider>
  </NavigationContext.Provider>;
  const screen = await renderScreen(tree(options?.focused, options?.visible));
  if (options) await waitForHomeGovernance(() => expect(sourcesReady).toBe(true));
  return { screen, reference, tree, catalogReads, itemReads, followingReads: () => followingReads, failureProbe, fixture };
}

it('holds Discover\'s card places while its curation first arrives: cards, not list rows', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  onTestFinished(() => release());
  const { screen } = await renderDiscoverWithOneJob({ view: 'discover', focused: true, visible: true, holdCurated: held });
  await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.discover.loading').length).toBeGreaterThan(0));
  expect(screen.findAllByTestId('store.discover.loading:skeleton-row')).toHaveLength(0);
  expect(screen.findAllByTestId('store.discover.loading.featured:skeleton-card').length).toBeGreaterThan(0);
  expect(screen.findAllByTestId('store.discover.loading.cards:skeleton-card').length).toBeGreaterThan(0);
});

it.each(['jobs', 'job', 'category'])('acquires only the displayed choices on the %s page', async view => {
  const { screen, itemReads } = await renderDiscoverWithOneJob({ view, focused: true, visible: true, unusedApp: true });
  await waitForHomeGovernance(() => expect(screen.findAllByTestId(view === 'jobs' ? 'store.jobs.list' : view === 'job'
    ? 'store.job.groups' : 'store.category.items').length).toBeGreaterThan(0));
  await flushHookEffects();
  expect(itemReads.filter(url => url.includes('coollabsio') || url.includes('coolify'))).toEqual([]);
  if (view === 'jobs') expect(itemReads).toEqual([]);
});

it.each(['discover', 'jobs', 'job', 'category'])('reads %s curation only while the retained page is visible', async view => {
  const { screen, tree, catalogReads, itemReads } = await renderDiscoverWithOneJob({ view, focused: false, visible: false });
  expect(catalogReads).toHaveLength(0);
  expect(itemReads).toHaveLength(0);
  await screen.update(tree(false, true));
  await waitForHomeGovernance(() => expect(catalogReads).toHaveLength(1));
  const activeItemReads = itemReads.length;
  await screen.update(tree(false, false));
  expect(catalogReads).toHaveLength(1);
  expect(itemReads).toHaveLength(activeItemReads);
});

/** What a chip draws: its label, then its count when it has one. */
const chipText = (screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) =>
  screen.findHostByTestId(testID)!.findAll(node => typeof node.props?.children === 'string')
    .map(node => node.props.children as string).join(' ');

it('puts Installed, Updates and every kind on the phone chip row, each one press to its page, with no Browse by kind', async () => {
  const { screen } = await renderDiscoverWithOneJob();
  const { storage } = await import('@/sync/domains/state/storage');
  const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { rememberMachineAdministrationTargetObservation } = await import('@/sync/domains/state/machineAdministrationUiState');
  const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
  const scope = storage.getState().settingsScope!;
  const { serverId, accountId } = scope;
  await act(async () => {
    storage.getState().applyMachines([
      createHydratedPlainMachineFixture({ id: 'workstation', accountId, machine: { activeAt: Date.now() } }),
      createHydratedPlainMachineFixture({ id: 'laptop', accountId, machine: { active: false, activeAt: 1 } }),
    ], true, { sourceServerId: serverId, sourceAccountId: accountId });
    storage.getState().markMachineListSettled(serverId);
    rememberMachineAdministrationTargetObservation(scope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins, {
      serverIdentityId: serverId, machineId: 'workstation',
    });
  });
  await waitForHomeGovernance(() => expect(screen.findAllHostsByTestId('store.discover.chips.installed').length).toBeGreaterThan(0));
  expect(screen.findAllHostsByTestId('store.discover.pinned.kinds.row')).toHaveLength(0);
  expect(screen.findAllByTestId('store.discover.kinds')).toHaveLength(0);
  const opens = async (testID: string) => {
    await press(screen, testID);
    const top = { ...nav.top() };
    await act(async () => { nav.back(); });
    return top;
  };
  expect((await opens('store.discover.chips.installed')).params).toMatchObject({
    view: 'installed', machine: JSON.stringify({ serverId, machineId: 'workstation' }),
  });
  expect((await opens('store.discover.chips.updates')).params).toEqual({ view: 'updates' });
  expect((await opens('store.discover.chips.kind.software')).params).toMatchObject({ view: 'kind', kind: 'software' });
  expect((await opens('store.discover.chips.kind.bot')).pathname).toBe('/plugins/bots');
});

it('reads Following once when Discover presents and opens its canonical registry listing', async () => {
  const { screen, tree, followingReads } = await renderDiscoverWithOneJob({ view: 'discover', focused: true, visible: false, communityFollowing: true });
  await flushHookEffects();
  expect(followingReads()).toBe(0);
  await screen.update(tree(true, true));
  await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.following.row.nightly-triage').length).toBeGreaterThan(0));
  expect(followingReads()).toBe(1);
  await press(screen, 'store.following.row.nightly-triage');
  expect(nav.top()).toMatchObject({
    pathname: '/plugins',
    params: { selection: JSON.stringify({
      type: 'registryItem', kind: 'asset', sourceId: 'community-following', itemId: 'nightly-triage', version: '2',
    }) },
  });
});

// The Home's own Community index is a listed source without anybody adding it.
it('opens the listing of the Home\'s own Index from Following when Cloud has the same slug and version', async () => {
  const homeUrl = 'https://following-index.test';
  const catalogUrl = `${homeUrl}${COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1}`;
  const summary = {
    sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: 'nightly-triage', kind: 'workflow',
    version: '2', title: 'Followed triage workflow', publisher: { name: 'Index author', accountId: 'publisher' },
  } as const;
  const customExact = communityIndexListingUrlV1(catalogUrl, summary.itemId, summary.version);
  const cloudExact = communityIndexListingUrlV1(officialCatalogUrl, summary.itemId, summary.version);
  const exactReads: string[] = [];
  const creatorProfile = { profileUrl: 'https://profiles.example.test/@index-author' };
  const listing = (url: string, title: string) => {
    exactReads.push(url);
    const payload = freezeRegistryWorkflowV1({ version: summary.version, definition: { version: 1, inputs: [], defaults: {}, blocks: [{
      kind: 'wait', id: 'notes', document: { text: `${title} instructions`, references: [], attachments: [] },
    }] }, automations: [] });
    const requestedProfile = new URL(url).searchParams.get('creatorProfile') === '1';
    return Response.json({ summary: { ...summary, title }, payload, fetchedAt: 1,
      ...(requestedProfile ? { creatorProfile } : {}) });
  };
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(homeUrl, {
    key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] },
  }, 'updated', {
    serverFeatures: createRootLayoutFeaturesResponse({ features: { communityIndex: { enabled: true } } }),
    handleRequest: async path => {
      if (path === COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1) {
        return Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary }] });
      }
      if (path === `${COMMUNITY_INDEX_HTTP_PATH_V1}/following`) return Response.json({ listings: [summary] });
      const requested = new URL(path, homeUrl);
      if (`${requested.origin}${requested.pathname}` === customExact) return listing(requested.href, 'Custom Index triage');
      return null;
    },
    handleExternalRequest: async url => url === cloudExact
      ? listing(cloudExact, 'Cloud Index triage')
      : new Response(null, { status: 503 }),
  });
  onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); nav.reset(); detailsPane.available = true; });
  await fixture.hydrateAccountSettings();
  nav.reset();
  nav.setParams({ view: 'discover' });
  detailsPane.available = false;
  const screen = await renderScreen(<AppPaneProvider><Harness nativeListing /></AppPaneProvider>);
  await press(screen, `store.following.row.${summary.itemId}`);
  await waitForHomeGovernance(() => expect(exactReads.length).toBeGreaterThan(0));
  const customProfileExact = new URL(customExact);
  customProfileExact.searchParams.set('creatorProfile', '1');
  customProfileExact.searchParams.set('listingDetails', '1');
  expect(exactReads).toEqual([customProfileExact.href]);
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Custom Index triage'));
  expect(screen.findHostByTestId('store.listing.byline.profile')?.props.accessibilityRole).toBe('link');
});

it('counts Updates on its chip only after a completed check found some', async () => {
  const { screen } = await renderDiscoverWithOneJob();
  await waitForHomeGovernance(() => expect(screen.findAllHostsByTestId('store.discover.chips.updates').length).toBeGreaterThan(0));
  // No check has completed: unknown draws no count.
  expect(chipText(screen, 'store.discover.chips.updates')).not.toMatch(/\d/);
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const { publishStoreUpdatesCount } = await import('../updates/storeUpdatesSummary');
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  await act(async () => { publishStoreUpdatesCount(lifetime, 3); });
  expect(chipText(screen, 'store.discover.chips.updates')).toMatch(/\b3\b/);
  expect(screen.findHostByTestId('store.discover.chips.updates')!.props.accessibilityLabel).toContain('3');
  await act(async () => { publishStoreUpdatesCount(lifetime, 0); });
  expect(chipText(screen, 'store.discover.chips.updates')).not.toMatch(/\d/);
});

it('offers the kinds once when the curated catalog cannot be reached: the chip row, never a second copy in the page', async () => {
  const { screen, catalogReads } = await renderDiscoverWithOneJob({ view: 'discover', focused: true, visible: true, curatedUnavailable: true });
  await waitForHomeGovernance(() => expect(catalogReads.length).toBeGreaterThan(0));
  await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.kind.search.failure').length).toBeGreaterThan(0));
  expect(screen.findAllHostsByTestId('store.discover.chips.kind.software').length).toBeGreaterThan(0);
  expect(screen.findAllByTestId('store.discover.kinds')).toHaveLength(0);
});

it('does not report catalogs that wait for a Machine as unreachable when Discover falls back to the catalogs', async () => {
  // No Machine here: the Machine-read catalogs (Chrome Web Store, skills.sh) answer needs_machine. That is the catalog's
  // prerequisite, said on its own kind page, not an outage of "everything else" (QA-SHELL-1114 F2).
  const { screen } = await renderDiscoverWithOneJob({ view: 'discover', focused: true, visible: true, curatedUnavailable: true });
  await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.kind.search.failure').length).toBeGreaterThan(0));
  const { RegistrySourcesUnavailable } = await import('@/components/capabilities/add/RegistrySourcesUnavailable');
  const reported = () => screen.root.findAllByType(RegistrySourcesUnavailable)
    .filter(node => node.props.testID === 'store.kind.search.failure')
    .flatMap(node => node.props.failures.map((failure: { message: string; details?: readonly string[] }) =>
      [failure.message, ...(failure.details ?? [])].join(' ')));
  // The other catalogs answer 503 in this fixture, so the line exists; only its Machine-waiting members are wrong.
  await waitForHomeGovernance(() => expect(reported().length).toBeGreaterThan(0));
  await flushHookEffects();
  expect(reported().filter(line => /needs_machine|needsMachine/.test(line))).toEqual([]);
});

it('keeps the fallback on reopening Discover without reading Account inventory for missing catalog items', async () => {
  const { screen, tree, fixture } = await renderDiscoverWithOneJob({ view: 'discover', focused: true, visible: true, curatedUnavailable: true });
  const fallback = () => screen.findAllByTestId('store.kind.search.failure');
  await waitForHomeGovernance(() => expect(fallback().length).toBeGreaterThan(0));
  const scope = { serverId: fixture.home.id, accountId: 'artifact-account' };
  await waitForHomeGovernance(() => expect(getProviderCatalogSnapshot(scope)?.status).toBe('ready'));
  await flushHookEffects();
  const warmStart = fixture.requests.length;
  await screen.update(tree(false, false));
  await screen.update(tree(true, true));
  await waitForHomeGovernance(() => expect(fallback().length).toBeGreaterThan(0));
  await flushHookEffects();

  const catalogReads = fixture.requests.map(request => request.path).filter(path =>
    /^\/v1\/account\/entity-rows\/(mcp|acp|prompt-library(?:\/skill-rules)?)$/.test(path));
  expect(catalogReads).toEqual([]);
  expect(fixture.requests.slice(warmStart).filter(request => request.path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toEqual([]);
});

it('says the curated outage and the other catalogs\' outage as one line when Discover falls back to the catalogs', async () => {
  // Curated sources and the fallback catalogs both fail here: the page states one outage, not one line per reader.
  const { screen } = await renderDiscoverWithOneJob({ view: 'discover', focused: true, visible: true, curatedUnavailable: true });
  const { RegistrySourcesUnavailable } = await import('@/components/capabilities/add/RegistrySourcesUnavailable');
  const lines = () => screen.root.findAllByType(RegistrySourcesUnavailable);
  await waitForHomeGovernance(() => expect(lines().some(node => node.props.testID === 'store.kind.search.failure')).toBe(true));
  await flushHookEffects();
  expect(lines()).toHaveLength(1);
  expect(lines()[0]!.props.failures.length).toBeGreaterThan(1);
});

it('keeps the catalogs it fell back to on the page while Retry reads the curated outage again', async () => {
  // A refresh of the failed curation must not swap the page to its first-load skeleton: that unmounted every kind's
  // read owner, and a later failed read left only the built-in kinds (FIDELITY-STORE-OPS-1115 D1).
  const { screen } = await renderDiscoverWithOneJob({ view: 'discover', focused: true, visible: true, curatedUnavailable: true });
  const line = () => screen.findAllHostsByTestId('store.kind.search.failure')[0];
  await waitForHomeGovernance(() => expect(line()).toBeDefined());
  await flushHookEffects();
  const shown = line();
  const skeletons: number[] = [];
  const retry = screen.findAllByTestId('store.kind.search.failure.retry')[0]!;
  await act(async () => {
    retry.props.onPress();
    skeletons.push(screen.findAllByTestId('store.discover.loading').length);
  });
  await flushHookEffects();
  skeletons.push(screen.findAllByTestId('store.discover.loading').length);
  expect(skeletons).toEqual([0, 0]);
  expect(line() === shown).toBe(true);
});

it('keeps the retained Discover choices mounted while presentation withdraws native demand', async () => {
  const { screen, tree, catalogReads } = await renderDiscoverWithOneJob({ view: 'discover', focused: true, visible: true });
  await waitForHomeGovernance(() => expect(screen.findAllHostsByTestId('store.discover.directory.review-skill').length).toBeGreaterThan(0));
  const choice = screen.findAllHostsByTestId('store.discover.directory.review-skill')[0];
  await screen.update(tree(false, false));
  expect(screen.findAllHostsByTestId('store.discover.directory.review-skill')[0] === choice).toBe(true);
  expect(catalogReads).toHaveLength(1);
  await screen.update(tree(true, true));
  expect(screen.findAllHostsByTestId('store.discover.directory.review-skill')[0] === choice).toBe(true);
});

it('keeps Discover rows in the covered native scene when its listing carries a Machine', async () => {
  detailsPane.available = false;
  const { screen } = await renderDiscoverWithOneJob({
    view: 'discover', focused: true, visible: true, retainedNativeDirectory: true,
  });
  const { storage } = await import('@/sync/domains/state/storage');
  const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
  const { rememberMachineAdministrationTargetObservation } = await import('@/sync/domains/state/machineAdministrationUiState');
  const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
  const scope = storage.getState().settingsScope!;
  const { serverId, accountId } = scope;
  await act(async () => {
    storage.getState().applyMachines([
      createHydratedPlainMachineFixture({ id: 'workstation', accountId, machine: { activeAt: Date.now() } }),
      createHydratedPlainMachineFixture({ id: 'offline', accountId, machine: { active: false, activeAt: 1 } }),
    ], true, { sourceServerId: serverId, sourceAccountId: accountId });
    storage.getState().markMachineListSettled(serverId);
    rememberMachineAdministrationTargetObservation(scope, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins, {
      serverIdentityId: serverId, machineId: 'workstation',
    });
  });

  const choiceId = 'store.discover.directory.review-skill';
  await waitForHomeGovernance(() => expect(screen.findHostByTestId(choiceId)).not.toBeNull());
  const choice = screen.findHostByTestId(choiceId);
  await press(screen, choiceId);
  expect(nav.top().pathname).toBe('/(app)/plugins/listing');
  expect(nav.top().params.machine).toBe(JSON.stringify({ serverId, machineId: 'workstation' }));
  expect(screen.findHostByTestId(choiceId)).toBe(choice);
  await act(async () => { nav.back(); });
  expect(nav.top().pathname).toBe('/plugins');
  expect(screen.findHostByTestId(choiceId)).toBe(choice);
});

it('says once why the featured item is featured, on its own card', async () => {
  const { screen } = await renderDiscoverWithOneJob({ view: 'discover', focused: true, visible: true, featured: true });
  const shelves = () => screen.findAllByTestId('store.discover.featured').filter(node => 'projection' in node.props);
  await waitForHomeGovernance(() => expect(shelves()).not.toHaveLength(0));
  // Cards need a measured width, which this renderer has not: read what the shelf gives its card.
  const { items, projection, description } = shelves()[0]!.props;
  expect(items.map(projection.description)).toEqual(['Works with Reviews']);
  expect(description).toBeUndefined();
});

it('gives same-local-id jobs from two sources distinct mounted focus-return targets', async () => {
  // Exact copies are intentionally deduped; these jobs share an editorial id but offer different native choices.
  const { screen } = await renderDiscoverWithOneJob({ view: 'jobs', focused: true, visible: true, distinctJobChoices: true }, true, true);
  await measureCards(screen, 'store.jobs.list:stage');
  await waitForHomeGovernance(() => expect(screen.getTextContent().split('Review code').length).toBeGreaterThan(2));
  const cards = screen.findAll(node => typeof node.type === 'string'
    && String(node.props.testID ?? node.props['data-testid'] ?? '').startsWith('store.jobs.list.')
    && (typeof node.props.onPress === 'function' || typeof node.props.onClick === 'function')
    && (node.type === 'button' || node.props.accessibilityRole === 'button' || node.props.role === 'button'));
  expect(cards).toHaveLength(2);
  expect(new Set(cards.map(card => card.props.testID ?? card.props['data-testid'])).size).toBe(cards.length);
});

it('opens the qualified category All link with a non-empty accessible directory name', async () => {
  const { screen } = await renderDiscoverWithOneJob();
  await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.discover.directory').length).toBeGreaterThan(0));
  // Drive the shared Collection group action, whose link is the real category ingress.
  const action = screen.findAll(node => typeof node.props.testID === 'string'
    && node.props.testID.startsWith('store.discover.directory:group:') && node.props.testID.endsWith(':action'))[0];
  expect(action).toBeDefined();
  await press(screen, action!.props.testID);
  expect(nav.top().params).toMatchObject({ view: 'category', category: 'reviews', catalogSource: HAPPIER_PICKS_SOURCE_ID });
  await waitForHomeGovernance(() => expect(screen.findAllByTestId('store.category.items').length).toBeGreaterThan(0));
  const category = screen.findAll(node => node.props.testID === 'store.category.items'
    && typeof node.props.accessibilityLabel === 'string')[0];
  expect(category?.props.accessibilityLabel.trim()).toBe('Reviews');
});

it('says failing curated sources on one line, names them on demand, and drops a recovered one', async () => {
  const { screen, failureProbe } = await renderDiscoverWithOneJob(undefined, true);
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const lines = () => screen.root.findAllByType(SurfaceStateCard).filter(node =>
    node.props.testID === 'store.discover.unavailable');
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Review skill'));
  // Two failing sources share one line; their names wait behind Details.
  await waitForHomeGovernance(() => expect(lines()).toHaveLength(1));
  expect(screen.getTextContent()).not.toContain('Failure probe');
  await screen.pressByTestIdAsync('store.discover.unavailable.details');
  expect(screen.findAllByTestId('store.discover.unavailable.sources').length).toBeGreaterThan(0);
  const { RegistrySourcesUnavailable } = await import('@/components/capabilities/add/RegistrySourcesUnavailable');
  // This harness's text owner renders the key alone, so the named lines are counted, not read.
  expect(screen.root.findAllByType(RegistrySourcesUnavailable)[0]!.props.failures).toHaveLength(2);
  failureProbe.failing = false;
  await screen.pressByTestIdAsync('store.discover.unavailable.retry');
  // One source still fails: the line names it, and the recovered one is gone.
  await waitForHomeGovernance(() => expect(lines()[0]?.props.title.includes('Failure probe')).toBe(false));
  expect(lines()).toHaveLength(1);
  expect(screen.getTextContent()).toContain('Review skill');
});

const mcpIdentityCases: readonly Readonly<{
  name: string; upstreamTitle?: string; curatedSource?: string; curatedVersion?: string;
  selectionVersion?: string; unnamed?: boolean; expectedTitle: string;
}>[] = [
  { name: 'the authored unversioned choice resolved by its own detail', expectedTitle: 'Playwright' },
  { name: 'the upstream authored name', upstreamTitle: 'Browser tools', expectedTitle: 'Browser tools' },
  { name: 'a direct unnamed listing', unnamed: true, expectedTitle: 'io.github.microsoft/playwright-mcp' },
  { name: 'a different curated source', curatedSource: 'other', expectedTitle: 'io.github.microsoft/playwright-mcp' },
  { name: 'a different curated version', curatedVersion: '0.0.85', expectedTitle: 'io.github.microsoft/playwright-mcp' },
  { name: 'an exact authored pin', selectionVersion: '0.0.86', curatedVersion: '0.0.86', expectedTitle: 'Playwright' },
  { name: 'an explicit pin with its unversioned editorial name', selectionVersion: '0.0.86', expectedTitle: 'Playwright' },
];
it.each(mcpIdentityCases)('names the shared MCP detail from $name without opening sibling bodies', async testCase => {
  const reference = { type: 'registryItem' as const, kind: 'mcpServer' as const,
    sourceId: 'builtin:mcp-registry', itemId: 'io.github.microsoft/playwright-mcp',
    ...(testCase.selectionVersion ? { version: testCase.selectionVersion } : {}) };
  const server = { name: reference.itemId, description: 'Browser automation', version: '0.0.86',
    ...(testCase.upstreamTitle ? { title: testCase.upstreamTitle } : {}),
    packages: [{ registryType: 'npm', identifier: '@playwright/mcp', version: '0.0.86',
      runtimeHint: 'npx', transport: { type: 'stdio' } }] };
  const curated = MarketplaceIndexSourceSnapshotV1Schema.parse({
    source: { id: HAPPIER_PICKS_SOURCE_ID, title: 'Picks', kind: 'curated', sourceUrl: DEFAULT_CURATED_MARKETPLACE_SOURCE_URL },
    freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [], diagnostics: [],
    discovery: { items: testCase.unnamed ? [] : [
      { id: 'playwright', title: 'Playwright', reference: { ...reference,
        sourceId: testCase.curatedSource ?? reference.sourceId,
        version: testCase.curatedVersion } },
      ...['unused-one', 'unused-two'].map(itemId => ({ id: itemId, title: itemId, reference: { ...reference, itemId } })),
    ], categories: [], jobs: [] },
  });
  const bodyReads: string[] = [];
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(`https://mcp-identity-${++fixtureSequence}.test`,
    { key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] } }, 'updated', {
      handleExternalRequest: async href => {
        if (href === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL) return Response.json(curated);
        const url = new URL(href);
        if (url.hostname !== 'registry.modelcontextprotocol.io') return new Response(null, { status: 503 });
        if (url.pathname.endsWith('/v0.1/servers')) return Response.json({ servers: [{ server }], metadata: { count: 1 } });
        bodyReads.push(url.pathname);
        return Response.json({ server });
      },
    });
  onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); nav.reset(); });
  nav.reset();
  nav.setParams({ view: 'kind', kind: 'mcpServer', selection: JSON.stringify(reference) });
  detailsPane.available = true;
  let sourcesReady = false;
  function SourceReadiness() { sourcesReady = useRegistrySources(undefined).hasValue; return null; }
  // Match the existing native MCP fixture: the real source owner resolves before the selection is presented.
  const tree = (visible: boolean) => <><SourceReadiness /><PluginSurfaceFocusEligibilityProvider active={visible} presentationActive={visible}>
    <AppPaneProvider><Harness nativeListing /></AppPaneProvider>
  </PluginSurfaceFocusEligibilityProvider></>;
  const screen = await renderScreen(tree(false));
  await waitForHomeGovernance(() => expect(sourcesReady).toBe(true));
  await screen.update(tree(true));
  await waitForHomeGovernance(() => {
    const header = screen.findHostByTestId('mcp.add.detail.header');
    const heading = header?.findAll(node => typeof node.type === 'string'
      && node.props.accessibilityRole === 'header' && node.props['aria-level'] === 1)[0];
    const title = heading?.children.filter(child => typeof child === 'string').join('');
    expect(title).toBe(testCase.expectedTitle);
  });
  // The mono ID's middle-ellipsis spans are separate text nodes in this renderer.
  if (testCase.expectedTitle !== reference.itemId) expect(screen.getTextContent().replace(/\s/g, '')).toContain(reference.itemId);
  // An unversioned read resolves the pointer, then the detail reads that exact pin. No sibling body opens.
  await waitForHomeGovernance(() => expect(bodyReads).toHaveLength(testCase.selectionVersion ? 1 : 2));
  for (const path of bodyReads) expect(decodeURIComponent(path)).toContain(`/servers/${reference.itemId}/versions/`);
  if (testCase.selectionVersion) expect(bodyReads.every(path => decodeURIComponent(path).endsWith(`/versions/${testCase.selectionVersion}`))).toBe(true);
});

it('keeps the editorial MCP name after a catalog row opens its resolved registry body', async () => {
  const reference = { type: 'registryItem' as const, kind: 'mcpServer' as const,
    sourceId: 'builtin:mcp-registry', itemId: 'io.github.microsoft/playwright-mcp' };
  const server = { name: reference.itemId, description: 'Catalog browser automation', version: '0.0.86',
    packages: [{ registryType: 'npm', identifier: '@playwright/mcp', version: '0.0.86',
      runtimeHint: 'npx', transport: { type: 'stdio' } }] };
  const curated = MarketplaceIndexSourceSnapshotV1Schema.parse({
    source: { id: HAPPIER_PICKS_SOURCE_ID, title: 'Picks', kind: 'curated', sourceUrl: DEFAULT_CURATED_MARKETPLACE_SOURCE_URL },
    freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [], diagnostics: [],
    discovery: { items: [
      { id: 'playwright', title: 'Playwright', reference },
      { id: 'unused', title: 'Unused sibling', reference: { ...reference, itemId: 'unused-sibling' } },
    ], categories: [], jobs: [] },
  });
  const bodyReads: string[] = [];
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(`https://mcp-catalog-name-${++fixtureSequence}.test`,
    { key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] } }, 'updated', {
      handleExternalRequest: async href => {
        if (href === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL) return Response.json(curated);
        const url = new URL(href);
        if (url.hostname !== 'registry.modelcontextprotocol.io') return new Response(null, { status: 503 });
        if (url.pathname.endsWith('/v0.1/servers')) return Response.json({ servers: [{ server }], metadata: { count: 1 } });
        bodyReads.push(decodeURIComponent(url.pathname));
        return Response.json({ server: { ...server, description: 'Resolved Playwright browser automation' } });
      },
    });
  onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); nav.reset(); });
  nav.reset();
  const { McpAddModal } = await import('@/components/settings/mcpServers/add/openMcpAddModal');
  const { renderInCollectionLayout, measureMountedCollections } = await import('@/dev/testkit/render/renderInCollectionLayout');
  const sources = await renderHook(() => useRegistrySources(undefined));
  try {
    await waitForHomeGovernance(() => expect(sources.getCurrent().hasValue).toBe(true));
  } finally {
    await sources.unmount();
  }
  const screen = await renderInCollectionLayout(
    <PluginSurfaceFocusEligibilityProvider active presentationActive>
      <AppPaneProvider><McpAddModal params={{ modeKey: 'catalog', sourceId: reference.sourceId, query: 'Playwright' }} onClose={() => {}} /></AppPaneProvider>
    </PluginSurfaceFocusEligibilityProvider>, 'stacked');
  const row = `mcp.add.row.${reference.itemId}`;
  await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
  await measureMountedCollections(screen, { width: 390 });
  await press(screen, row);
  await measureMountedCollections(screen, { width: 390 });
  // The selected HTTP body supplies different purpose text: assert it has arrived before naming the detail.
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Resolved Playwright browser automation'));
  expect(bodyReads.some(path => path.endsWith(`/servers/${reference.itemId}/versions/0.0.86`))).toBe(true);
  await waitForHomeGovernance(() => {
    const header = screen.findHostByTestId('mcp.add.detail.header');
    const heading = header?.findAll(node => typeof node.type === 'string'
      && node.props.accessibilityRole === 'header' && node.props['aria-level'] === 1)[0];
    expect(heading, 'selected catalog detail has a real heading').toBeDefined();
    expect(heading?.children.filter(child => typeof child === 'string').join(''), 'selected catalog body retains its editorial MCP name').toBe('Playwright');
  });
  const header = screen.findHostByTestId('mcp.add.detail.header');
  expect(header?.findAll(node => typeof node.type === 'string' && node.children.includes('P')).length).toBeGreaterThan(0);
  expect(screen.getTextContent().replace(/\s/g, '')).toContain(reference.itemId);
  for (const path of bodyReads) expect(path).toContain(`/servers/${reference.itemId}/versions/`);
});

it('hands native MCP Text edits through a lazy pane-to-page transition without URL disclosure', async () => {
  const reference = { type: 'registryItem', kind: 'mcpServer', sourceId: 'builtin:mcp-registry', itemId: 'example/region', version: '1.0.0' } as const;
  const server = { name: reference.itemId, title: 'Regional tool', description: 'Choose a region', version: reference.version,
    packages: [{ registryType: 'npm', identifier: '@example/region', version: reference.version, runtimeHint: 'npx', transport: { type: 'stdio' },
      environmentVariables: [{ name: 'API_KEY', isRequired: true, isSecret: true }] }] };
  const registryReads: string[] = [];
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://store-native-handoff.test',
    { key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] } }, 'updated', {
      handleExternalRequest: async href => {
        const url = new URL(href);
        if (url.hostname !== 'registry.modelcontextprotocol.io') return new Response(null, { status: 503 });
        registryReads.push(url.pathname);
        return Response.json(url.pathname.endsWith('/v0.1/servers')
          ? { servers: [{ server }], metadata: { count: 1 } }
          : { server: { ...server, name: decodeURIComponent(url.pathname.split('/servers/')[1]!.split('/versions/')[0]!) } });
      },
    });
  onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); nav.reset(); });
  nav.reset();
  nav.setParams({ view: 'kind', kind: 'mcpServer', selection: JSON.stringify(reference) });
  detailsPane.available = true;
  let sourcesReady = false;
  function SourceReadiness() { sourcesReady = useRegistrySources(undefined).hasValue; return null; }
  // Route-module loading is asynchronous in the real workspace. The old pane must leave before the new body mounts.
  const tree = (visible: boolean, listingReady = false) => <><SourceReadiness /><PluginSurfaceFocusEligibilityProvider active={visible} presentationActive={visible}>
    <AppPaneProvider><Harness nativeListing nativeListingReady={listingReady} retainedDirectory /></AppPaneProvider>
  </PluginSurfaceFocusEligibilityProvider></>;
  const screen = await renderScreen(tree(false));
  const measureEnv = async () => act(async () => {
    let node = screen.findByTestId('mcp.add.env.row.0');
    while (node && typeof node.props.onLayout !== 'function') node = node.parent;
    expect(node).not.toBeNull();
    node!.props.onLayout({ nativeEvent: { layout: { width: 900, height: 100 } } });
  });
  await waitForHomeGovernance(() => expect(sourcesReady).toBe(true));
  await flushHookEffects();
  expect(registryReads).toHaveLength(0);
  await screen.update(tree(true));
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add.env.row.0')).not.toBeNull());
  // The pane names the kind; the listing's own header names the item (ede9ea79cf8).
  expect(screen.findByTestId('store.kind.mcpServer.detailPane.header.title')?.props.children).toBe('capabilities.store.kindWord.mcpServer');
  expect(screen.getTextContent()).toContain('Regional tool');
  await measureEnv();
  await act(async () => { screen.findAll(node => node.props?.testID === 'mcp.add.env.row.0.type' && typeof node.props.onSelect === 'function')[0]!.props.onSelect('literal'); });
  const field = 'mcp.add.env.row.0.value';
  await waitForHomeGovernance(() => expect(screen.findHostByTestId(field)).not.toBeNull());
  await act(async () => { screen.findHostByTestId(field)!.props.onChangeText('europe-west'); });
  expect(screen.findHostByTestId(field)!.props.value).toBe('europe-west');
  await press(screen, 'store.kind.mcpServer.detailPane.openAsPage');
  expect(nav.top().pathname).toBe('/(app)/plugins/listing');
  expect(typeof nav.top().params.continuation).toBe('string');
  expect(JSON.stringify(nav.top().params)).not.toContain('europe-west');
  await flushHookEffects();
  expect(screen.findHostByTestId(field)).toBeNull();
  await screen.update(tree(true, true));
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add.env.row.0')).not.toBeNull());
  await measureEnv();
  await waitForHomeGovernance(() => expect(screen.findHostByTestId(field)?.props.value).toBe('europe-west'));
  // Back keeps the originating review alive; another native selection and explicit Cancel start fresh reviews.
  await act(async () => { nav.back(); });
  await act(async () => { nav.setParams({ selection: JSON.stringify(reference) }); });
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add.env.row.0')).not.toBeNull());
  await measureEnv();
  expect(screen.findHostByTestId(field)?.props.value).toBe('europe-west');
  await act(async () => { nav.setParams({ selection: JSON.stringify({ ...reference, itemId: 'example/other' }) }); });
  // The web identifier's middle-ellipsis spans are separate text nodes in this renderer.
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toMatch(/example\s*\/other/));
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add.env.row.0')).not.toBeNull());
  await measureEnv();
  expect(screen.findHostByTestId(field)?.props.value).toBeUndefined();
  await act(async () => { nav.setParams({ selection: JSON.stringify(reference) }); });
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toMatch(/example\s*\/region/));
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add.env.row.0')).not.toBeNull());
  await measureEnv();
  expect(screen.findHostByTestId(field)?.props.value).toBeUndefined();
  await act(async () => { screen.findAll(node => node.props?.testID === 'mcp.add.env.row.0.type' && typeof node.props.onSelect === 'function')[0]!.props.onSelect('literal'); });
  await act(async () => { screen.findHostByTestId(field)!.props.onChangeText('non-native-private'); });
  await act(async () => { nav.setParams({ selection: JSON.stringify({ ...reference, kind: 'skill', itemId: 'example/skill' }) }); });
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add.env.row.0')).toBeNull());
  await act(async () => { nav.setParams({ selection: JSON.stringify(reference) }); });
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add.env.row.0')).not.toBeNull());
  await measureEnv();
  expect(screen.findHostByTestId(field)?.props.value).toBeUndefined();
  await act(async () => { screen.findAll(node => node.props?.testID === 'mcp.add.env.row.0.type' && typeof node.props.onSelect === 'function')[0]!.props.onSelect('literal'); });
  await act(async () => { screen.findHostByTestId(field)!.props.onChangeText('discarded-review'); });
  await press(screen, 'store.kind.mcpServer.detailPane.header.close');
  await act(async () => { nav.setParams({ selection: JSON.stringify(reference) }); });
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add.env.row.0')).not.toBeNull());
  await measureEnv();
  expect(screen.findHostByTestId(field)?.props.value).toBeUndefined();
  // The active Account retires while neither native pane nor lazy page body is mounted.
  await act(async () => { screen.findAll(node => node.props?.testID === 'mcp.add.env.row.0.type' && typeof node.props.onSelect === 'function')[0]!.props.onSelect('literal'); });
  await act(async () => { screen.findHostByTestId(field)!.props.onChangeText('scope-private'); });
  await screen.update(tree(true, false));
  await press(screen, 'store.kind.mcpServer.detailPane.openAsPage');
  await flushHookEffects();
  expect(screen.findHostByTestId(field)).toBeNull();
  const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  await act(async () => { retireActiveServerAccountScopeLifetime(); });
  await screen.update(tree(true, true));
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add.env.row.0')).not.toBeNull());
  await measureEnv();
  expect(screen.findHostByTestId(field)?.props.value).toBeUndefined();
});

it('opens the acknowledged MCP server from a pushed listing and Back returns to the Store job', async () => {
  const { buildStoreListingRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
  const { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowMutationV1Schema } =
    await import('@happier-dev/protocol/mcp/servers/serverRowsV1');
  const reference = { type: 'registryItem', kind: 'mcpServer', sourceId: 'builtin:mcp-registry',
    itemId: 'io.github.microsoft/playwright-mcp', version: '0.0.86' } as const;
  const server = { name: reference.itemId, title: 'Playwright', description: 'Control a browser', version: reference.version,
    packages: [{ registryType: 'npm', identifier: '@playwright/mcp', version: reference.version,
      transport: { type: 'stdio' } }] };
  type McpCatalogContent = Extract<NonNullable<ReturnType<typeof McpServerCatalogRowMutationV1Schema.parse>['content']>, { t: 'plain' }>;
  let content: McpCatalogContent = { t: 'plain', v: { v: 1, servers: [], bindings: [] } };
  let revision = 1;
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://store-mcp-open-saved.test',
    { key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] } }, 'updated', {
      handleRequest: async (path, init) => {
        if (path !== MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return null;
        if (init?.method !== 'POST') return Response.json({ status: 'present', revision, content });
        const mutation = McpServerCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
        if (mutation.expectedRevision !== revision || mutation.content?.t !== 'plain') {
          return Response.json({ status: 'conflict', revision });
        }
        content = mutation.content;
        revision += 1;
        return Response.json({ status: 'updated', revision, cursor: revision });
      },
      handleExternalRequest: async href => {
        const url = new URL(href);
        if (url.hostname !== 'registry.modelcontextprotocol.io') return new Response(null, { status: 503 });
        return Response.json(url.pathname.endsWith('/v0.1/servers') ? { servers: [{ server }], metadata: { count: 1 } } : { server });
      },
    });
  onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); nav.reset(); });
  nav.reset();
  detailsPane.available = false;
  nav.setParams({ view: 'job', job: 'browser' });
  nav.push(buildStoreListingRoute(reference, null));
  const screen = await renderScreen(<AppPaneProvider><Harness nativeListing /></AppPaneProvider>);
  await waitForHomeGovernance(() => expect(screen.findAllByTestId('mcp.add:primary')
    .find(node => typeof node.props.onPress === 'function')?.props.disabled).toBe(false));
  await press(screen, 'mcp.add:primary');
  await waitForHomeGovernance(() => expect(content.v.servers).toHaveLength(1));
  await waitForHomeGovernance(() => expect(screen.findByTestId('mcp.add:added')).not.toBeNull());

  // Expo's browser Back traversal settles after the press has already pushed the next route.
  nav.deferBrowserBack();
  await press(screen, 'mcp.add:open-added');
  await act(async () => { nav.flushBrowserBack(); });
  expect(nav.top()).toEqual({ pathname: `/settings/mcp/${content.v.servers[0]!.id}`, params: { afterAdd: '1' } });
  await act(async () => { nav.back(); });
  expect(nav.top()).toEqual({ pathname: '/plugins', params: { view: 'job', job: 'browser' } });
});

const selected = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
  const label = screen.findHostByTestId('route.selection')!.props
    .accessibilityLabel as string;
  return label ? JSON.parse(label) : null;
};

it('opens a Discover item as its listing beside the page on a wide window, and Back returns to the job it came from', async () => {
  detailsPane.available = true;
  const { screen, reference } = await renderDiscoverWithOneJob();
  // Store → Discover (the default page) → Browse by job → the job.
  // A lone job uses the shared shelf's catalog row (RegistryShelf, 8e153aa1c91), not a measured card grid.
  await press(screen, `store.discover.jobs.${JSON.stringify([HAPPIER_PICKS_SOURCE_ID, 'review'])}.row`);
  expect(nav.top().params).toMatchObject({ view: 'job', job: 'review' });
  // The job's choice opens its exact listing in the pane: the page stays, the route names the selection.
  await press(screen, 'store.job.groups.review-skill');
  await waitForHomeGovernance(() =>
    expect(selected(screen)).toEqual(reference),
  );
  expect(nav.top().params).toMatchObject({ view: 'job', job: 'review' });
  expect(nav.top().pathname).toBe('/plugins');
  expect(
    screen.findAllHostsByTestId('store.job.detailPane').length,
  ).toBeGreaterThan(0);
  // Closing the pane keeps the job page where it was; Back from the job returns to Discover.
  await act(async () => {
    nav.setParams({ selection: undefined });
  });
  expect(selected(screen)).toBeNull();
  expect(
    screen.findAllHostsByTestId('store.job.groups').length,
  ).toBeGreaterThan(0);
  await act(async () => {
    nav.back();
  });
  expect(nav.top().params).toEqual({});
  await waitForHomeGovernance(() =>
    expect(
      screen.findAllHostsByTestId(`store.discover.jobs.${JSON.stringify([HAPPIER_PICKS_SOURCE_ID, 'review'])}.row`).length,
    ).toBeGreaterThan(0),
  );
});

it('pushes a Discover item as its own listing page where no pane fits, and Back returns to the same job', async () => {
  detailsPane.available = false;
  const { screen, reference } = await renderDiscoverWithOneJob();
  // A lone job uses the shared shelf's catalog row (RegistryShelf, 8e153aa1c91), not a measured card grid.
  await press(screen, `store.discover.jobs.${JSON.stringify([HAPPIER_PICKS_SOURCE_ID, 'review'])}.row`);
  await press(screen, 'store.job.groups.review-skill');
  expect(nav.top().pathname).toBe('/(app)/plugins/listing');
  expect(JSON.parse(nav.top().params.selection!)).toEqual(reference);
  await waitForHomeGovernance(() =>
    expect(screen.findAllHostsByTestId('route.listing').length).toBeGreaterThan(
      0,
    ),
  );
  await act(async () => {
    nav.back();
  });
  expect(nav.top().params).toMatchObject({ view: 'job', job: 'review' });
  await waitForHomeGovernance(() =>
    expect(
      screen.findAllHostsByTestId('store.job.groups.review-skill').length,
    ).toBeGreaterThan(0),
  );
});

it('opens the Store as a main screen: no Back or bar title, its own title row, the search field open across the column', async () => {
  const { screen } = await renderDiscoverWithOneJob();
  await waitForHomeGovernance(() => expect(screen.findAllHostsByTestId('store.discover.search').length).toBeGreaterThan(0));
  // The tab bar is a main screen's way around (owner 11-10): no bar, no Back; the page's title row names the Store.
  expect(nav.stackOptions.at(-1)).toMatchObject({ headerShown: false });
  expect(screen.findAllByProps({ testID: 'store.discover.header' })[0]?.props.title).toBe('settingsPlugins.surfaces.storeTitle');
  // The Store's search stands open on arrival (owner 12-19, DESIGN Catalogs §2): no magnifier, nothing to close.
  expect(screen.findAllHostsByTestId('store.discover.search:toggle')).toHaveLength(0);
  expect(screen.findAllHostsByTestId('store.discover.search:close')).toHaveLength(0);
});

it('hands a submitted query to Search and leaves the retained Discover field empty', async () => {
  const { screen } = await renderDiscoverWithOneJob();
  // `pushRetainingCurrent` keeps this Discover instance mounted under Search; render it alone so it stays mounted too.
  await screen.update(<NavigationContext.Provider value={createNavigationPropMock({ isFocused: () => true })}>
    <PluginSurfaceFocusEligibilityProvider active presentationActive>
      <AppPaneProvider><StoreDiscoverPage project={null} /></AppPaneProvider>
    </PluginSurfaceFocusEligibilityProvider>
  </NavigationContext.Provider>);
  const field = () => screen.findAllHostsByTestId('store.discover.search').find(node => typeof node.props.onChangeText === 'function')!;
  await waitForHomeGovernance(() => expect(field()).toBeDefined());
  await act(async () => { field().props.onChangeText('goose'); });
  expect(field().props.value).toBe('goose');
  await act(async () => { field().props.onSubmitEditing?.({ nativeEvent: { text: 'goose' } }); });
  expect(nav.top().params).toMatchObject({ view: 'search', q: 'goose' });
  expect(field().props.value).toBe('');
});
