import * as React from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { registrySourceSupportsKindV1 } from '@happier-dev/protocol/registries';
import { REGISTRY_ITEMS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import { listAppRegistrySources } from '@/registries/appRegistrySources';
import * as actionFrontDoor from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

// The real card and New App render in a Node renderer without a browser document.
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

// Wide by default; the phone footer case sets a phone's width.
const viewport = vi.hoisted(() => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({ useWindowDimensions: () => viewport, Dimensions: { get: () => viewport } });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);
// The recycler draws only what its viewport holds; a Node renderer measures none, so a window's worth stands in.
vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, renderItemLimit: 20 }));
// The Machine RPC transport is the boundary; nothing is reachable in this test.
vi.mock('@/sync/ops/scm/machineScm', () => ({
  machineScmHostingRepositoryDescribePublishTargets: vi.fn<typeof import('@/sync/ops/scm/machineScm').machineScmHostingRepositoryDescribePublishTargets>(async () => ({
    success: false,
    error: 'Machine unavailable',
  })),
}));

afterEach(() => standardCleanup());

const { createPlainPromptLibraryCatalogHomeFixture } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { NewAppScreen } = await import('./NewAppScreen');
const { ModalCardFooterActions } = await import('@/modal/components/card/ModalCardFooterActions');
const { HappierNodeOutletView } = await import('@happier-dev/plugin-ui/presentation');

/** The dialog footer's actions, drawn beside the log's place (d4d43dd9338); the deploy ask's reveal follows them. */
function footerActions(footer: unknown) {
  const outlet = React.Children.toArray((footer as React.ReactElement<{ children?: React.ReactNode }>).props.children)
    .find((child): child is React.ReactElement<React.ComponentProps<typeof HappierNodeOutletView>> =>
      React.isValidElement(child) && child.type === HappierNodeOutletView)!;
  const actions = outlet.props.render!(null) as React.ReactElement<React.ComponentProps<typeof ModalCardFooterActions>>;
  expect(actions.type).toBe(ModalCardFooterActions);
  return actions;
}

describe('New app registry gallery', () => {
  it('renders safely and cannot advance without an available starter selection', async () => {
    // Catalog availability alone does not choose a starter.
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    // Continue waits for a choice; the other ways in (Already built, the catalog) keep it on the dialog.
    expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(true);
    expect(screen.findByTestId('newApp.description')).toBeNull();
    expect(screen.findByTestId('newApp.create')).toBeNull();
  });
});

describe('the start subtitle and footer (lab f-b1)', () => {
  it('shows the f-b1 subtitle and "Nothing is created yet" footer note at both wide and phone widths', async () => {
    const wide = await renderScreen(<NewAppScreen onClose={() => {}} />);
    expect(wide.getTextContent()).toContain('Your code, something already built, or an app from the catalog.');
    expect(wide.getTextContent()).toContain('Nothing is created yet');
    expect(wide.getTextContent()).not.toContain('Pick one to continue');
    await wide.unmount();

    viewport.width = 390;
    viewport.height = 844;
    try {
      const phone = await renderScreen(<NewAppScreen onClose={() => {}} />);
      expect(phone.findByTestId('newApp.continue')).toBeTruthy();
      expect(phone.getTextContent()).toContain('Your code, something already built, or an app from the catalog.');
      expect(phone.getTextContent()).toContain('Nothing is created yet');
      expect(phone.getTextContent()).not.toContain('Pick one to continue');
      await phone.unmount();

      const setChrome = vi.fn();
      const phoneDialog = await renderScreen(<NewAppScreen onClose={() => {}} setChrome={setChrome} />);
      const lastChrome = setChrome.mock.calls.at(-1)?.[0];
      expect(lastChrome?.subtitle).toBe('Your code, something already built, or an app from the catalog.');
      expect(footerActions(lastChrome?.footer).props.note).toBe('Nothing is created yet');
      await phoneDialog.unmount();
    } finally {
      viewport.width = 1440;
      viewport.height = 1000;
    }
  });
});

const BUNDLED_STARTER_SOURCE_ID = 'happier.deployment.templates/starters';

async function starterHome(serverUrl: string, options: {
  catalogResponse?: Promise<Response>;
  onRead?: () => void;
  settings?: object;
  disabledSourceIds?: string[];
} = {}) {
  const { catalogResponse, onRead, settings, disabledSourceIds = [] } = options;
  const catalog = JSON.parse(readFileSync(new URL('../../../../../../packages/plugins/deployment-templates/resources/registry/starters.json', import.meta.url), 'utf8'));
  return createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
    key: 'registry-sources', value: { v: 2, disabledSourceIds, sources: [{
      id: 'starter-catalog', title: 'Project starters', format: 'happier-catalog', kinds: ['starter'],
      url: serverUrl + '/starters.json', enabled: true, addedAt: 0,
    }] },
  }, 'updated', { settings, handleRequest: async path => {
    if (path !== '/starters.json') return null;
    onRead?.();
    // Each request gets its own body: a search may ask again after the held answer was read once.
    return (await catalogResponse)?.clone() ?? Response.json(catalog);
  } });
}

it('opens Deploy an app with one registry-sources read and no Prompt Library catalog activation', async () => {
  const { PROMPT_LIBRARY_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
  const projectCatalog = vi.fn();
  const fixture = await starterHome('https://new-app-registry-source-demand.test', { onRead: projectCatalog });
  const start = fixture.requests.length;
  const screen = await renderScreen(<NewAppScreen onClose={() => {}} starter={{ itemId: 'static-website' }} />);
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false));
    await flushHookEffects({ cycles: 8 });
    const requests = fixture.requests.slice(start).filter(request => request.method === 'GET');
    const promptLibraryReads = requests.filter(({ path }) => path === PROMPT_LIBRARY_ROWS_ROUTE_V1
      || path.startsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1 + '/')).map(({ path }) => path);
    const settingsReads = requests.filter(({ path }) => path === '/v2/account/settings' || path.startsWith('/v2/account/settings/'));
    expect({ promptLibraryReads, settingsReads, projectCatalogReads: projectCatalog.mock.calls.length }).toEqual({
      promptLibraryReads: [PROMPT_LIBRARY_ROWS_ROUTE_V1 + '/registry-sources'],
      settingsReads: [],
      projectCatalogReads: 1,
    });
  } finally {
    await screen.unmount();
    await fixture.dispose();
  }
});

it('reads starters only when the gallery opens and keeps the deep-linked starter for configuration', async () => {
  const reads = vi.fn();
  const fixture = await starterHome('https://new-app-starter-demand.test', { onRead: reads });
  const screen = await renderScreen(<NewAppScreen onClose={() => {}} startOn="describe" starter={{ itemId: 'static-website' }} />);
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.description')).not.toBeNull());
    await flushHookEffects({ cycles: 8 });
    expect(reads).not.toHaveBeenCalled();

    await screen.pressByTestIdAsync('newApp.back');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false));
    expect(reads).toHaveBeenCalledTimes(1);
    await screen.pressByTestIdAsync('newApp.continue');
    expect(screen.findByTestId('newApp.details')).toBeTruthy();
    // Configure is titled with the chosen starter, not like Describe your app (PAGE-ACCEPT-176 R8-D8).
    const { PageHeader } = await import('@/components/ui/layout/PageHeader');
    expect(screen.findAllByType(PageHeader).map(node => node.props.title)).toEqual(['Static website']);
    await flushHookEffects({ cycles: 8 });
    expect(reads).toHaveBeenCalledTimes(1);
  } finally {
    await screen.unmount();
    await fixture.dispose();
  }
});

it.each([true, false])('names the failed app catalog without claiming the rest is here (another catalog answers: %s)', async anotherAnswers => {
  const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
  const { BUILT_IN_REGISTRY_SOURCES_V1 } = await import('@happier-dev/protocol/registries');
  const { t } = await import('@/text');
  const serverUrl = `https://new-app-app-catalog-failure-${anotherAnswers}.test`;
  const readyUrl = serverUrl + '/ready.json';
  const failedUrl = serverUrl + '/failed.json';
  const readySource = deriveMarketplaceSourceId(readyUrl);
  const failedSource = deriveMarketplaceSourceId(failedUrl);
  const failedTitle = 'Workshop catalog';
  const failed = vi.fn(() => new Response(null, { status: 503 }));
  const sourceReads = vi.fn(() => Response.json({ schemaVersion: 1, apps: [{ itemId: 'workshop-web', app: {
    schemaVersion: 1, title: 'Workshop Web', compose: { document: 'services:\n  app:\n    image: nginx:1\n', profiles: [], services: ['app'] },
    variables: [], generatedSecrets: [], domains: [], volumes: [],
  } }] }));
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
    key: 'registry-sources', value: { v: 2,
      disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.map(source => source.id),
      sources: [
        { id: readySource, url: readyUrl, title: 'Public catalog', format: 'happier-catalog', kinds: ['app'], enabled: anotherAnswers, addedAt: 1 },
        { id: failedSource, url: failedUrl, title: failedTitle, format: 'happier-catalog', kinds: ['app'], enabled: true, addedAt: 1 },
      ],
    },
  }, 'updated', { handleRequest: async path => path === '/ready.json' ? sourceReads() : path === '/failed.json' ? failed() : null });
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    try {
      await waitForHomeGovernance(() => {
        expect(failed).toHaveBeenCalled();
        if (anotherAnswers) expect(screen.getTextContent()).toContain('Workshop Web');
        expect(screen.findByTestId('newApp.appCatalogFailure:' + failedSource)).not.toBeNull();
      });
      const text = screen.getTextContent();
      expect(text).not.toContain(t('capabilities.store.sourcesHidden', { count: 1 }));
      expect(text).toContain(t('promptLibrary.registriesStatus.unreachableSource', { source: failedTitle }));
      expect(sourceReads).toHaveBeenCalledTimes(anotherAnswers ? 1 : 0);
    } finally { await screen.unmount(); }
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('leads the catalog tiles with the app that is called what was searched for', async () => {
  const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
  const { BUILT_IN_REGISTRY_SOURCES_V1 } = await import('@happier-dev/protocol/registries');
  const serverUrl = 'https://new-app-ranked-search.test';
  const sourceUrl = serverUrl + '/apps.json';
  const app = (itemId: string, title: string) => ({ itemId, app: {
    schemaVersion: 1, title, compose: { document: 'services:\n  app:\n    image: nginx:1\n', profiles: [], services: ['app'] },
    variables: [], generatedSecrets: [], domains: [], volumes: [],
  } });
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
    key: 'registry-sources', value: { v: 2, disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.map(source => source.id),
      sources: [{ id: deriveMarketplaceSourceId(sourceUrl), url: sourceUrl, title: 'Public catalog', format: 'happier-catalog',
        kinds: ['app'], enabled: true, addedAt: 1 }] },
  }, 'updated', { handleRequest: async path => path === '/apps.json' ? Response.json({ schemaVersion: 1, apps: [
    app('backup', 'Backup for PostgreSQL'), app('viewer', 'Viewer for PostgreSQL'), app('postgresql', 'PostgreSQL'),
  ] }) : null });
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    try {
      await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.catalog.backup')).not.toBeNull());
      await act(async () => { screen.changeTextByTestId('newApp.code.address', 'postgresql'); });
      await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.catalog.postgresql')).not.toBeNull());
    } finally { await screen.unmount(); }
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('leads the catalog tiles with the app whose repository was pasted, and keeps them for a repository no app has', async () => {
  const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
  const { BUILT_IN_REGISTRY_SOURCES_V1 } = await import('@happier-dev/protocol/registries');
  const serverUrl = 'https://new-app-pasted-catalog-repository.test';
  const sourceUrl = serverUrl + '/apps.json';
  const app = (itemId: string, title: string) => ({ itemId, app: {
    schemaVersion: 1, title, compose: { document: 'services:\n  app:\n    image: nginx:1\n', profiles: [], services: ['app'] },
    variables: [], generatedSecrets: [], domains: [], volumes: [],
  } });
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
    key: 'registry-sources', value: { v: 2, disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.map(source => source.id),
      sources: [{ id: deriveMarketplaceSourceId(sourceUrl), url: sourceUrl, title: 'Public catalog', format: 'happier-catalog',
        kinds: ['app'], enabled: true, addedAt: 1 }] },
  }, 'updated', { handleRequest: async path => path === '/apps.json' ? Response.json({ schemaVersion: 1, apps: [
    app('9router', '9router'), app('activepieces', 'Activepieces'), app('linkding', 'Linkding'),
  ] }) : null });
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    const tiles = () => ['9router', 'activepieces', 'linkding'].filter(id => screen.findByTestId(`newApp.catalog.${id}`) !== null);
    const paste = (address: string) => act(async () => { screen.changeTextByTestId('newApp.code.address', address); });
    try {
      await waitForHomeGovernance(() => expect(tiles()).toEqual(['9router', 'activepieces']));
      await paste('https://github.com/sissbruecker/linkding');
      await waitForHomeGovernance(() => expect(tiles()).toEqual(['9router', 'linkding']));
      const text = screen.getTextContent();
      expect(text.indexOf('Linkding')).toBeLessThan(text.indexOf('9router'));
      await paste('https://github.com/acme/ops-tools');
      await waitForHomeGovernance(() => expect(tiles()).toEqual(['9router', 'activepieces']));
      await paste('sissbruecker/linkding');
      await waitForHomeGovernance(() => expect(tiles()).toEqual(['9router', 'linkding']));
      const shortAddressText = screen.getTextContent();
      expect(shortAddressText.indexOf('Linkding')).toBeLessThan(shortAddressText.indexOf('9router'));
    } finally { await screen.unmount(); }
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

/** Starters join Something new or already built when the step's search names them (lab dt10-what-repo; R6 D1). */
async function searchStarters(screen: Awaited<ReturnType<typeof renderScreen>>, term: string) {
  await act(async () => { screen.changeTextByTestId('newApp.code.address', term); });
}

async function describeApp(onClose: () => void) {
  const screen = await renderScreen(<NewAppScreen onClose={onClose} />);
  await searchStarters(screen, 'static');
  await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.starter:static-website')).toBeTruthy());
  await screen.pressByTestIdAsync('newApp.starter:static-website');
  await screen.pressByTestIdAsync('newApp.continue');
  await act(async () => {
    screen.changeTextByTestId('newApp.description', 'An order page for my bakery.');
    screen.changeTextByTestId('newApp.nameField', 'Rye orders');
  });
  return screen;
}

it('offers only app starters when the search names them: a starter that declares no app deploy shape is not one (journey-deploy src)', async () => {
  const fixture = await starterHome('https://new-app-app-starters.test');
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    // At rest Something new or already built holds its four ways in; a search naming all three brings the app starters.
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.describeApp')).toBeTruthy());
    expect(screen.findByTestId('newApp.starter:static-website')).toBeNull();
    await searchStarters(screen, 'e');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.starter:static-website')).toBeTruthy());
    expect(screen.findByTestId('newApp.starter:expo-blank')).toBeTruthy();
    expect(screen.findByTestId('newApp.starter:coder-docker'), 'a workspace template is not an app starter').toBeNull();
    await screen.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('shows a linked workspace starter even though it is excluded from app starter search', async () => {
  const fixture = await starterHome('https://new-app-workspace-starter-link.test');
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} starter={{ itemId: 'coder-docker' }} />);
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false);
      expect(screen.getTextContent()).toContain('Coder Docker workspaces');
    });
    await screen.pressByTestIdAsync('newApp.continue');
    expect(screen.findByTestId('newApp.description')).toBeTruthy();
    expect(screen.findByTestId('newApp.details')).toBeTruthy();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it.each([false, true])('opens the chosen Store starter on Describe and goes back to Source (summary=%s)', async withSummary => {
  const fixture = await starterHome('https://new-app-store-starter-entry.test');
  try {
    const { Modal } = await import('@/modal');
    const { useOpenNewApp } = await import('./newAppPresentation');
    const hook = await renderHook(useOpenNewApp);
    const pointer = { sourceId: 'starter-catalog', itemId: 'static-website' };
    await act(async () => hook.getCurrent()(withSummary ? {
      ...pointer, kind: 'starter', title: 'Static website',
    } : pointer));
    const modal = vi.mocked(Modal.show).mock.lastCall?.[0];
    if (!modal) throw new Error('Expected the New App dialog');
    const screen = await renderScreen(<modal.component {...modal.props} onClose={() => {}} />);
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('newApp.description')).toBeTruthy();
      expect(screen.findByTestId('newApp.details')).toBeTruthy();
    });
    expect(screen.findByTestId('newApp.continue')).toBeNull();
    await screen.pressByTestIdAsync('newApp.back');
    expect(screen.findByTestId('newApp.description')).toBeNull();
    expect(screen.findByTestId('newApp.starter:static-website')).toBeTruthy();
    await screen.unmount();
    await hook.unmount();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('keeps the catalog entry selected when two starter sources publish the same item ID', async () => {
  const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
  const { BUILT_IN_REGISTRY_SOURCES_V1 } = await import('@happier-dev/protocol/registries');
  const { PageHeader } = await import('@/components/ui/layout/PageHeader');
  const serverUrl = 'https://new-app-exact-starter.test';
  const sources = ['Studio starter', 'Workshop starter'].map((title, index) => {
    const url = `${serverUrl}/starters-${index}.json`;
    return { id: deriveMarketplaceSourceId(url), title, url, format: 'happier-catalog' as const,
      kinds: ['starter' as const], enabled: true, addedAt: index };
  });
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
    key: 'registry-sources', value: { v: 2, sources,
      disabledSourceIds: BUILT_IN_REGISTRY_SOURCES_V1.map(source => source.id) },
  }, 'updated', { handleRequest: async path => {
    const source = sources.find(item => new URL(item.url).pathname === path);
    if (!source) return null;
    return Response.json({ schemaVersion: 1, starters: [{ itemId: 'site', starter: {
      repository: `https://github.com/acme/${source.title.split(' ')[0]!.toLowerCase()}`,
      title: source.title, description: `${source.title} description`, tags: ['web'],
      buildGoal: `Build with ${source.title}`, deploy: { framework: 'html', output: 'static' },
    } }] });
  } });
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    await searchStarters(screen, 'starter');
    const offered = () => screen.findAll(node => sources.some(source => source.title === node.props.accessibilityLabel)
      && typeof node.props.onPress === 'function');
    await waitForHomeGovernance(() => expect(new Set(offered().map(node => node.props.accessibilityLabel)).size).toBe(2));
    const second = offered().at(-1)!;
    const title = second.props.accessibilityLabel;
    await act(async () => { second.props.onPress(); });
    await screen.pressByTestIdAsync('newApp.continue');
    expect(screen.findAllByType(PageHeader).map(node => node.props.title)).toEqual([title]);
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('keeps the selected starter and writing while adding a Machine, including cancellation', async () => {
  const fixture = await starterHome('https://new-app-starter-machine.test');
  try {
    const onClose = vi.fn();
    const screen = await describeApp(onClose);
    await screen.pressByTestIdAsync('newApp.addComputer');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.findByTestId('newApp.addMachine')).toBeTruthy();
    await screen.pressByTestIdAsync('newApp.back');
    expect(screen.findByTestId('newApp.description')?.props.value).toBe('An order page for my bakery.');
    expect(screen.findByTestId('newApp.nameField')?.props.value).toBe('Rye orders');
    await screen.pressByTestIdAsync('newApp.back');
    expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false);
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('shows the catalog loading state until its first registry response arrives', async () => {
  let releaseCatalog: (response: Response) => void = () => {};
  const catalogResponse = new Promise<Response>(resolve => { releaseCatalog = resolve; });
  const readCatalog = vi.fn();
  const fixture = await starterHome('https://new-app-starter-loading.test', {
    catalogResponse, onRead: readCatalog, disabledSourceIds: [BUNDLED_STARTER_SOURCE_ID],
  });
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    await searchStarters(screen, 'static');
    await waitForHomeGovernance(() => {
      expect(readCatalog).toHaveBeenCalled();
      expect(screen.findByTestId('newApp.loading')).toBeTruthy();
    });
    expect(screen.findByTestId('newApp.starter:static-website')).toBeNull();
    expect(screen.findByTestId('newApp.startersEmpty')).toBeNull();
    const catalog = JSON.parse(readFileSync(new URL('../../../../../../packages/plugins/deployment-templates/resources/registry/starters.json', import.meta.url), 'utf8'));
    await act(async () => releaseCatalog(Response.json(catalog)));
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.starter:static-website')).toBeTruthy());
    expect(screen.findByTestId('newApp.loading')).toBeNull();
  } finally {
    releaseCatalog(Response.json({}));
    await standardCleanup();
    await fixture.dispose();
  }
});

it('searches starters with the same field as Your code (lab f1src: one search)', async () => {
  const fixture = await starterHome('https://new-app-starter-search.test');
  const record = fixture.read().record;
  if (record.key !== 'registry-sources') throw new Error('Expected the registry sources row');
  const sources = listAppRegistrySources({ record: record.value, pluginSources: [] });
  const expectedReads = (['starter', 'app'] as const).flatMap(kind => sources
    .filter(source => source.enabled && registrySourceSupportsKindV1(source, kind))
    .map(source => ({ kind, query: 'expo', sourceIds: [source.id] })));
  const reads: Array<{ kind: unknown; query: unknown; sourceIds: unknown }> = [];
  const create = actionFrontDoor.createFrontDoorActionExecute;
  const observer = vi.spyOn(actionFrontDoor, 'createFrontDoorActionExecute').mockImplementation((...args) => {
    const execute = create(...args);
    return Object.assign((...invocation: Parameters<typeof execute>) => {
      const [action, input] = invocation;
      if (action === REGISTRY_ITEMS_LIST_ACTION_ID_V1 && input && typeof input === 'object'
        && 'kind' in input && 'query' in input) {
        reads.push({ kind: input.kind, query: input.query, sourceIds: 'sourceIds' in input ? input.sourceIds : undefined });
      }
      return execute(...invocation);
    }, { prepare: execute.prepare, confirmed: execute.confirmed });
  });
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    // At rest the starters wait for the search (lab dt10-what-repo): only the step's ways in are tiles.
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.describeApp')).toBeTruthy());
    expect(screen.findByTestId('newApp.starter:expo-blank')).toBeNull();
    // Starters to browse: All starters is offered beside the section title.
    expect(screen.findByTestId('newApp.allStarters')).toBeTruthy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      for (const prefix of ['e', 'ex', 'exp', 'expo']) {
        await act(async () => { screen.changeTextByTestId('newApp.code.address', prefix); });
      }
      expect(reads.filter(read => read.query)).toEqual([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    } finally { vi.useRealTimers(); }
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.starter:expo-blank')).toBeTruthy());
    expect(screen.findByTestId('newApp.starter:static-website')).toBeNull();
    // Independent source reads may settle in any order. Each source gets just the final term.
    const searchReads = reads.filter(read => read.query);
    expect(searchReads).toEqual(expect.arrayContaining(expectedReads));
    expect(searchReads).toHaveLength(expectedReads.length);
  } finally {
    observer.mockRestore();
    await standardCleanup();
    await fixture.dispose();
  }
});

// COR4B (UI refinements 11-15 17:35Z): a pasted repository link is not a search term. The starters and the catalog
// stay as they were instead of searching for the link and showing nothing.
it('reads a pasted repository link as a link, never as a starter search', async () => {
  const fixture = await starterHome('https://new-app-starter-pasted-link.test');
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    await searchStarters(screen, 'expo');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.starter:expo-blank')).toBeTruthy());
    await act(async () => { screen.changeTextByTestId('newApp.code.address', 'https://github.com/acme/ops-tools'); });
    await flushHookEffects({ cycles: 8 });
    // The link ends the search: the step is back at rest, its ways in standing, with no "no matches" for the link.
    expect(screen.findByTestId('newApp.starter:expo-blank')).toBeNull();
    expect(screen.findByTestId('newApp.describeApp')).toBeTruthy();
    expect(screen.findByTestId('newApp.startersEmpty')).toBeNull();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('lets a fresh Home with no Machine browse and select bundled starters', async () => {
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://new-app-bundled-starters.test', {
    key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] },
  }, 'updated');
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    await searchStarters(screen, 'static');
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.starter:static-website')).toBeTruthy());
    expect(screen.findByTestId('newApp.allStarters')).toBeTruthy();
    expect(screen.findByTestId('newApp.needsMachine')).toBeNull();
    expect(screen.findByTestId('newApp.startersEmpty')).toBeNull();
    await screen.pressByTestIdAsync('newApp.starter:static-website');
    expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false);
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('shows an empty starter catalog when no sources are enabled, regardless of Machine presence', async () => {
  for (const online of [false, true]) {
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(`https://new-app-starters-${online ? 'online' : 'none'}.test`, {
      key: 'registry-sources', value: { v: 2, disabledSourceIds: [BUNDLED_STARTER_SOURCE_ID], sources: [] } }, 'updated');
    try {
      if (online) {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const scope = storage.getState().settingsScope;
        if (!scope) throw new Error('Expected admitted Home Account');
        await publishMachineInventoryForTest(scope, [createMachineFixture({ activeAt: Date.now() })]);
      }
      const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
      await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.startersEmpty')).toBeTruthy());
      expect(screen.findByTestId('newApp.needsMachine')).toBeNull();
      expect(screen.findByTestId('newApp.allStarters')).toBeNull();
      expect(screen.findByTestId('newApp.describeApp')).toBeTruthy();
      await screen.unmount();
    } finally {
      await standardCleanup();
      await fixture.dispose();
    }
  }
});

it('makes an unavailable starter supplier visible instead of an empty gallery', async () => {
  const fixture = await starterHome('https://new-app-starter-failure.test', {
    catalogResponse: Promise.resolve(new Response('Unavailable', { status: 503 })),
  });
  try {
    const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.catalogFailure:starter-catalog')).toBeTruthy());
    expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(true);
    expect(screen.findByTestId('newApp.loading')).toBeNull();
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('shows a single starter state while a search replaces an unavailable Machine supplier', async () => {
  const { BUILT_IN_REGISTRY_SOURCES_V1 } = await import('@happier-dev/protocol/registries');
  const { deriveMarketplaceSourceId } = await import('@happier-dev/protocol/marketplace');
  const serverUrl = 'https://new-app-starters-retry-state.test';
  const url = serverUrl + '/starters.json';
  let release: (response: Response) => void = () => {};
  const response = new Promise<Response>(resolve => { release = resolve; });
  let retrying = false;
  const fetchStarters = vi.fn(async () => {
    if (!retrying) throw new TypeError('Browser cannot read this source');
    return response;
  });
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
    key: 'registry-sources', value: { v: 2,
      disabledSourceIds: [...BUILT_IN_REGISTRY_SOURCES_V1.map(source => source.id), BUNDLED_STARTER_SOURCE_ID],
      sources: [{ id: deriveMarketplaceSourceId(url), title: 'Project starters', format: 'happier-catalog',
        kinds: ['starter'], url, enabled: true, addedAt: 1 }],
    },
  }, 'updated', { handleRequest: async path => path === '/starters.json' ? fetchStarters() : null });
  const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.needsMachine')).not.toBeNull());
    expect(screen.findByTestId('newApp.loading')).toBeNull();
    expect(screen.findByTestId('newApp.startersEmpty')).toBeNull();
    retrying = true;
    await act(async () => screen.changeTextByTestId('newApp.code.address', 'Expo'));
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.loading')).not.toBeNull());
    expect(screen.findByTestId('newApp.needsMachine')).toBeNull();
    expect(screen.findByTestId('newApp.startersEmpty')).toBeNull();
    expect(screen.findByTestId('newApp.starter:expo-blank')).toBeNull();
    const catalog = JSON.parse(readFileSync(new URL('../../../../../../packages/plugins/deployment-templates/resources/registry/starters.json', import.meta.url), 'utf8'));
    await act(async () => release(Response.json(catalog)));
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.starter:expo-blank')).not.toBeNull());
    expect(screen.findByTestId('newApp.loading')).toBeNull();
    expect(screen.findByTestId('newApp.needsMachine')).toBeNull();
    expect(screen.findByTestId('newApp.startersEmpty')).toBeNull();
  } finally {
    release(Response.json({}));
    await screen.unmount();
    await fixture.dispose();
  }
});

it('opens Create one inside phone New App and returns with the writing intact', async () => {
  const fixture = await starterHome('https://new-app-starter-managed-back.test', {
    settings: { managedMachineCreationEnabled: true },
  });
  try {
    const { NewAppMachineSetup } = await import('./NewAppMachineSetup');
    viewport.width = 390;
    viewport.height = 844;
    const screen = await describeApp(vi.fn());
    await screen.pressByTestIdAsync('newApp.addComputer');
    await waitForHomeGovernance(() => expect(screen.findAllByType(NewAppMachineSetup)).toHaveLength(1));
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.machineConnection.choice:create'), screen.getTextContent()).toBeTruthy());
    await screen.pressByTestIdAsync('newApp.machineConnection.choice:create');
    await screen.pressByTestIdAsync('newApp.machineConnection.primary');
    expect(screen.findByTestId('newApp.machineCreation')).toBeTruthy();
    expect(screen.findByTestId('newApp.back')).toBeNull();
    await screen.pressByTestIdAsync('newApp.machineCreation.back');
    expect(screen.findByTestId('newApp.description')?.props.value).toBe('An order page for my bakery.');
    expect(screen.findByTestId('newApp.nameField')?.props.value).toBe('Rye orders');
  } finally {
    viewport.width = 1440;
    viewport.height = 1000;
    await standardCleanup();
    await fixture.dispose();
  }
});

it('refuses a Machine arriving in another Home while preserving the New app draft', async () => {
  const fixture = await starterHome('https://new-app-starter-foreign-arrival.test');
  try {
    const { MachineAddFlowPage } = await import('@/components/machines/add/MachineAddFlowPage');
    const screen = await describeApp(vi.fn());
    await screen.pressByTestIdAsync('newApp.addComputer');
    await waitForHomeGovernance(() => expect(screen.findAllByType(MachineAddFlowPage)).toHaveLength(1));
    // The real connection owner reports its exact Home; it may be a retained task from another Home.
    await act(async () => screen.findByType(MachineAddFlowPage).props.onArrived({
      serverId: 'another-home', machineId: 'another-home-machine',
    }));
    expect(screen.findByTestId('newApp.addMachine')).toBeTruthy();
    expect(screen.findByTestId('newApp.machineHomeMismatch')).toBeTruthy();
    await screen.pressByTestIdAsync('newApp.back');
    expect(screen.findByTestId('newApp.description')?.props.value).toBe('An order page for my bakery.');
    expect(screen.findByTestId('newApp.nameField')?.props.value).toBe('Rye orders');
  } finally {
    await standardCleanup();
    await fixture.dispose();
  }
});

it('uses the question head, md flow width, flow step dots in headerTop, and no Cancel button on Start (deploy-flow-final-1203)', async () => {
  const { newAppDialogPresentation } = await import('./newAppPresentation');
  const presentation = newAppDialogPresentation();
  expect(presentation.chrome.header).toBe('question');
  expect(presentation.chrome.dimensions).toEqual({ size: 'md' });

  const chromes: Array<Record<string, unknown>> = [];
  const screen = await renderScreen(
    <NewAppScreen
      onClose={() => {}}
      setChrome={(chrome) => {
        if (chrome && typeof chrome === 'object') chromes.push(chrome as Record<string, unknown>);
      }}
    />,
  );
  try {
    const latest = chromes[chromes.length - 1]!;
    expect(latest.header).toBe('question');
    expect(latest.actions).toBeUndefined();
    const headerTop = latest.headerTop as React.ReactElement<{ kind?: string; stepCount?: number }> | null;
    expect(headerTop?.props.kind).toBe('flow');
    expect(headerTop?.props.stepCount).toBe(3);
    expect(screen.findByTestId('newApp.cancel')).toBeNull();
  } finally {
    await screen.unmount();
  }
});

it.each([390, 1440])('uses the card to scroll New App at %i px, with the heading in the phone scroll only', async (width) => {
  const { ScrollView } = await import('react-native');
  const { CustomModal } = await import('@/modal/components/CustomModal');
  const { newAppDialogPresentation } = await import('./newAppPresentation');
  const previous = { ...viewport };
  Object.assign(viewport, { width, height: 844 });
  try {
    const presentation = newAppDialogPresentation();
    const screen = await renderScreen(<CustomModal visible onClose={() => undefined} config={{
      id: 'new-app-scroll', type: 'custom', component: NewAppScreen,
      ...presentation, chrome: { ...presentation.chrome, titleTestID: 'new-app-question' },
    }} />);
    try {
      await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.other')).not.toBeNull());
      const scroller = screen.findByTestId('modal-card-body-scroll');
      expect(scroller).not.toBeNull();
      expect(scroller!.findAllByProps({ testID: 'newApp.other' }).length).toBeGreaterThan(0);
      expect(scroller!.findAllByProps({ testID: 'new-app-question' }).length > 0).toBe(width === 390);
      expect(screen.findByTestId('newApp.body')!.findAllByType(ScrollView)).toHaveLength(0);
      expect(screen.findByTestId('newApp.continue')).not.toBeNull();
    } finally { await screen.unmount(); }
  } finally { Object.assign(viewport, previous); }
});

it('keeps the draft across a real close for the app session with Kept from before you closed · Start over (deploy-flow-final-1203 ac-reopen)', async () => {
  const { resetNewAppSessionDraft } = await import('./newAppDraftSession');
  resetNewAppSessionDraft();
  const fixture = await starterHome('https://new-app-reopen-draft.test');
  try {
    const first = await renderScreen(<NewAppScreen onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(first.findByTestId('newApp.code.address')).not.toBeNull());
    await act(async () => {
      first.changeTextByTestId('newApp.code.address', 'storefront');
    });
    await first.unmount();

    const publish = await renderScreen(<NewAppScreen projectSourceId="other-source" onClose={() => {}} />);
    await publish.unmount();

    const chromes: Array<Record<string, unknown>> = [];
    const second = await renderScreen(
      <NewAppScreen
        onClose={() => {}}
        setChrome={(chrome) => {
          if (chrome && typeof chrome === 'object') chromes.push(chrome as Record<string, unknown>);
        }}
      />,
    );
    try {
      await waitForHomeGovernance(() => expect(second.findByTestId('newApp.code.address')?.props.value).toBe('storefront'));
      const latest = chromes[chromes.length - 1]!;
      const footer = footerActions(latest.footer);
      expect(footer.props.note).toBe('Kept from before you closed');
      expect(footer.props.noteAction?.label).toBe('Start over');
      await act(async () => {
        footer.props.noteAction!.onPress();
      });
      expect(second.findByTestId('newApp.code.address')?.props.value).toBe('');
    } finally {
      await second.unmount();
    }
  } finally {
    resetNewAppSessionDraft();
    await fixture.dispose();
  }
});

describe('deploy-flow-final-1203 Section B (f-b1–f-b5)', () => {
  const repositoryFor = (nameWithOwner: string) => ({
    provider: {
      id: 'happier.scm.forge.github/github',
      kind: 'github',
      displayName: 'GitHub',
      baseUrl: 'https://github.com',
    },
    repository: {
      nameWithOwner,
      cloneUrl: `https://github.com/${nameWithOwner}.git`,
      visibility: 'private',
    },
    protocol: 'https',
  });

  it('renders Your code and Already built in HappierRadioChoiceList rows (f-b1)', async () => {
    const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(
      'https://new-app-section-b-rows.test',
      { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } },
      'updated',
      {
        handleRequest: async (path) =>
          path.startsWith('/v1/projects/sources')
            ? Response.json({
                ok: true,
                sources: [
                  {
                    id: 'source-storefront',
                    revision: 1,
                    name: 'storefront',
                    repository: repositoryFor('fathom/storefront'),
                    defaultRef: 'main',
                    owner: { kind: 'account', accountId: 'alice' },
                    audience: [],
                    createdByAccountId: 'alice',
                  },
                  {
                    id: 'source-billing',
                    revision: 1,
                    name: 'billing-api',
                    repository: repositoryFor('fathom/billing-api'),
                    defaultRef: 'main',
                    owner: { kind: 'account', accountId: 'alice' },
                    audience: [],
                    createdByAccountId: 'alice',
                  },
                ],
                coverage: { complete: true, nextCursor: null },
              })
            : null,
      },
    );
    try {
      const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
      try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.code:source-storefront')).toBeTruthy());
        const choiceLists = screen.findAllByType(HappierRadioChoiceList);
        expect(choiceLists.length).toBeGreaterThanOrEqual(2);
        expect(choiceLists.every((node) => node.props.presentation === 'rows')).toBe(true);
        expect(screen.findByTestId('newApp.code.filters')).toBeNull();
        expect(screen.findByTestId('newApp.code:pagination:bar')).toBeNull();
        expect(screen.findByTestId('newApp.built.image')).toBeTruthy();
        expect(screen.findByTestId('newApp.built.compose')).toBeTruthy();
        await screen.pressByTestIdAsync('newApp.code:source-storefront');
        expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false);
      } finally {
        await screen.unmount();
      }
    } finally {
      await fixture.dispose();
    }
  });

  it('windows 300 Projects: the keyboard reaches and chooses the last, and choice and search survive Back (f-b2, f-b3)', async () => {
    const { SelectionList } = await import('@/components/ui/selectionList');
    const names = Array.from({ length: 300 }, (_, index) => `app-${String(index + 1).padStart(3, '0')}`);
    const sourceFor = (name: string) => ({
      id: `source-${name}`, revision: 1, name, repository: repositoryFor(`fathom/${name}`), defaultRef: 'main',
      owner: { kind: 'account', accountId: 'alice' }, audience: [], createdByAccountId: 'alice',
    });
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(
      'https://new-app-section-b-window.test',
      { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } },
      'updated',
      {
        handleRequest: async (path) => {
          const id = /^\/v1\/projects\/sources\/([^/?]+)$/.exec(path)?.[1];
          if (id) return Response.json({ ok: true, canManage: true, source: sourceFor(id.slice('source-'.length)) });
          return path.startsWith('/v1/projects/sources')
            ? Response.json({ ok: true, sources: names.map(sourceFor), coverage: { complete: true, nextCursor: null } })
            : null;
        },
      },
    );
    try {
      const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
      const list = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'newApp.code')!;
      const press = (key: string) => act(async () => {
        screen.findByTestId('newApp.code')!.props.onKeyDown({ key, preventDefault: () => {}, stopPropagation: () => {} });
      });
      try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.code:source-app-001')).toBeTruthy());
        expect(screen.findByTestId('newApp.code.filters')).toBeTruthy();
        expect(screen.findByTestId('newApp.code:pagination:bar'), 'the window needs no "Show more"').toBeNull();
        const drawn = names.filter((name) => screen.findByTestId(`newApp.code:source-${name}`) !== null);
        expect(drawn.length).toBeLessThan(names.length);

        await press('End');
        await press('Enter');
        expect(list().props.selectedOptionId).toBe('source-app-300');
        expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false);

        await act(async () => { screen.changeTextByTestId('newApp.code.address', 'app-29'); });
        // The chosen Project keeps its row whatever the search names.
        expect(screen.findByTestId('newApp.code:source-app-291')).toBeTruthy();
        expect(screen.findByTestId('newApp.code:source-app-300')).toBeTruthy();
        expect(screen.findByTestId('newApp.code:source-app-001')).toBeNull();

        await screen.pressByTestIdAsync('newApp.continue');
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft')).toBeTruthy());
        await screen.pressByTestIdAsync('newApp.back');
        expect(screen.findByTestId('newApp.code.address')?.props.value).toBe('app-29');
        expect(list().props.selectedOptionId).toBe('source-app-300');
        expect(screen.findByTestId('newApp.code:source-app-300')).toBeTruthy();
      } finally {
        await screen.unmount();
      }
    } finally {
      await fixture.dispose();
    }
  });

  it('offers Connect GitHub at Source until the Account holds a GitHub account, asking no Machine and keeping the draft (f-b4)', async () => {
    const { HappierInlineStateRow } = await import('@happier-dev/plugin-ui/presentation');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
    const { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } =
      await import('@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility');
    const { Modal } = await import('@/modal');
    const { machineScmHostingRepositoryDescribePublishTargets: machineProbe } = await import('@/sync/ops/scm/machineScm');
    const { t } = await import('@/text');
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(
      'https://new-app-section-b-gh-off.test',
      { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } },
      'updated',
      {
        handleRequest: async (path) =>
          path.startsWith('/v1/projects/sources')
            ? Response.json({ ok: true, sources: [], coverage: { complete: true, nextCursor: null } })
            : null,
      },
    );
    const previousProfile = storage.getState().profile;
    try {
      const scope = storage.getState().settingsScope;
      if (!scope) throw new Error('Expected admitted Home Account');
      const profileWith = (accounts: readonly unknown[]) => act(async () => {
        storage.getState().applyProfileForScope(scope, AccountProfileSchema.parse({
          ...previousProfile, id: scope.accountId, connectedAccountsV4: accounts }));
      });
      const connected = [{
        ref: { service: BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID.github.service, accountId: 'github-1' },
        status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true, configurationRevision: null, scopes: [],
      }];
      await profileWith([]);
      vi.mocked(machineProbe).mockClear();
      const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
      const row = () => screen.findAllByType(HappierInlineStateRow).find((node) => node.props.testID === 'newApp.code.connectGithub');
      try {
        await waitForHomeGovernance(() => expect(row()).toBeTruthy());
        expect(row()!.props.placement).toBe('list');
        expect(row()!.props).toMatchObject({ title: t('newApp.connectGithubTitle'), subtitle: t('newApp.connectGithubHint') });
        await screen.pressByTestIdAsync('newApp.built.image');
        expect(machineProbe).not.toHaveBeenCalled();
        const shown = vi.spyOn(Modal, 'show');
        await screen.pressByTestIdAsync('newApp.code.connectGithub:action');
        await waitForHomeGovernance(() => expect(shown).toHaveBeenCalledOnce());
        // The sheet says what the account is for here and leads with the method that reads repositories.
        expect(shown.mock.calls[0]![0].props).toMatchObject({ request: { intent: 'add', methodOrder: 'declaredDefault',
          reason: t('newApp.connectGithubTitle') } });
        shown.mockRestore();
        await profileWith(connected);
        expect(row()).toBeUndefined();
        expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false);
      } finally {
        await screen.unmount();
      }
    } finally {
      storage.setState({ profile: previousProfile });
      await fixture.dispose();
    }
  });

  it("lists the connected GitHub account's repositories without a Machine, searches every page and deploys the chosen one (f-b1, f-b2)", async () => {
    const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
    const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { SelectionList } = await import('@/components/ui/selectionList');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
    const { BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID } =
      await import('@happier-dev/protocol/connect/generatedBuiltInLegacyConnectedAccountCompatibility');
    const { t } = await import('@/text');
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(
      'https://new-app-section-b-repositories.test',
      { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [] } },
      'updated',
      {
        handleRequest: async (path) => path.startsWith('/v1/projects/sources')
          ? Response.json({ ok: true, sources: [{ id: 'source-storefront', revision: 1, name: 'storefront',
              repository: repositoryFor('fathom/storefront'), defaultRef: 'main', audience: [],
              owner: { kind: 'account', accountId: 'alice' }, createdByAccountId: 'alice' }],
            coverage: { complete: true, nextCursor: null } })
          : null,
      },
    );
    const previousProfile = storage.getState().profile;
    // GitHub's API is the boundary: the account-run directory Action answers for it, one page at a time.
    const page = (names: readonly string[], nextCursor: string | null) => ({ kind: 'page', nextCursor, partial: false,
      repositories: names.map((name) => ({ repositoryId: name, repositoryKey: `fathom/${name}`, defaultBranch: 'main' })) });
    const reads: unknown[] = [];
    let answer: (cursor: string | undefined) => unknown = () => page(['storefront', 'status-page'], null);
    const create = actionFrontDoor.createFrontDoorActionExecute;
    const observer = vi.spyOn(actionFrontDoor, 'createFrontDoorActionExecute').mockImplementation((...args) => {
      const execute = create(...args);
      return Object.assign((...invocation: Parameters<typeof execute>) => {
        const [action, input] = invocation;
        if (action !== ACTION_INVOKE_ACTION_ID_V1) return execute(...invocation);
        const request = (input as { input: { cursor?: string; query?: string } }).input;
        reads.push(request);
        return Promise.resolve({ ok: true as const, result: answer(request.cursor) });
      }, { prepare: execute.prepare, confirmed: execute.confirmed });
    });
    try {
      const scope = storage.getState().settingsScope;
      if (!scope) throw new Error('Expected admitted Home Account');
      const connect = (accountId: string) => act(async () => {
        storage.getState().applyProfileForScope(scope, AccountProfileSchema.parse({
          ...previousProfile, id: scope.accountId, connectedAccountsV4: [{
            ref: { service: BUNDLED_LEGACY_CONNECTED_ACCOUNT_COMPATIBILITY_BY_SERVICE_ID.github.service, accountId },
            status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: true, configurationRevision: null, scopes: [],
          }] }));
      });
      await connect('github-1');
      const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
      const choices = () => screen.findAllByType(HappierRadioChoiceList).filter((node) => node.props.testIDPrefix === 'newApp.code');
      try {
        // Few of them stand on the step in their two groups; the repository that is a Project already stands once.
        await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.code:repo:fathom/status-page')).toBeTruthy());
        await waitForHomeGovernance(() => expect(choices().map((node) => node.props.options.map((option: { id: string }) => option.id)))
          .toEqual([['source-storefront'], ['repo:fathom/status-page']]));
        expect(screen.getTextContent()).toContain(t('newApp.yourProjects'));
        expect(screen.getTextContent()).toContain(t('newApp.yourRepositories'));
        expect(screen.findByTestId('newApp.code.filters')).toBeNull();

        // Another account holds more, on two pages: the window, its filter, and a search that finds the second page's.
        answer = (cursor) => cursor ? page(['zebra'], null) : page(['admin', 'billing', 'docs'], 'next-page');
        reads.length = 0;
        await connect('github-2');
        await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.code:repo:fathom/billing')).toBeTruthy());
        expect(screen.findByTestId('newApp.code:repo:fathom/status-page')).toBeNull();
        expect(reads).toHaveLength(1);
        await screen.pressByTestIdAsync('newApp.code.filter:repositories');
        expect(screen.findByTestId('newApp.code:source-storefront')).toBeNull();
        await act(async () => { screen.changeTextByTestId('newApp.code.address', 'zebra'); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.code:repo:fathom/zebra')).toBeTruthy());
        expect(screen.findByTestId('newApp.code:repo:fathom/admin')).toBeNull();
        expect(reads).toHaveLength(2);
        expect(reads.every((read) => (read as { query?: string }).query === undefined), 'only the person\'s own repositories').toBe(true);

        const list = () => screen.findAllByType(SelectionList).find((node) => node.props.testID === 'newApp.code')!;
        await screen.pressByTestIdAsync('newApp.code:repo:fathom/zebra');
        expect(list().props.selectedOptionId).toBe('repo:fathom/zebra');
        // Searching on keeps the choice; Continue carries it to Where, and Back finds it without another read.
        await act(async () => { screen.changeTextByTestId('newApp.code.address', 'admin'); });
        expect(list().props.selectedOptionId).toBe('repo:fathom/zebra');
        expect(screen.findByTestId('newApp.continue')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('newApp.continue');
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft')).toBeTruthy());
        await screen.pressByTestIdAsync('newApp.back');
        expect(list().props.selectedOptionId).toBe('repo:fathom/zebra');
        expect(reads).toHaveLength(2);
      } finally {
        await screen.unmount();
      }

      // A sign-in GitHub shows no repositories to leaves the offer standing.
      answer = () => page([], null);
      const empty = await renderScreen(<NewAppScreen onClose={() => {}} />);
      try {
        // The dialog opens with the search it was closed with.
        await waitForHomeGovernance(() => expect(empty.findByTestId('newApp.code.address')?.props.value).toBe('admin'));
        await act(async () => { empty.changeTextByTestId('newApp.code.address', ''); });
        await waitForHomeGovernance(() => expect(empty.findByTestId('newApp.code.connectGithub:action')).toBeTruthy());
        expect(empty.findByTestId('newApp.code:source-storefront')).toBeTruthy();
      } finally {
        await empty.unmount();
      }

      // GitHub refuses: its cause is said with Retry, and the Projects stay.
      answer = () => ({ kind: 'failed', code: 'github_unauthorized' });
      const refused = await renderScreen(<NewAppScreen onClose={() => {}} />);
      try {
        await waitForHomeGovernance(() => expect(refused.findByTestId('newApp.code.repositoriesFailed:action')).toBeTruthy());
        expect(refused.getTextContent()).toContain(t('connectedServices.purposeTargets.accountReconnect'));
        expect(refused.getTextContent()).not.toContain('github_unauthorized');
        expect(refused.findByTestId('newApp.code:source-storefront')).toBeTruthy();
        answer = () => page(['status-page'], null);
        await refused.pressByTestIdAsync('newApp.code.repositoriesFailed:action');
        await waitForHomeGovernance(() => expect(refused.findByTestId('newApp.code:repo:fathom/status-page')).toBeTruthy());
      } finally {
        await refused.unmount();
      }
    } finally {
      observer.mockRestore();
      storage.setState({ profile: previousProfile });
      await fixture.dispose();
    }
  });
});

it('declares dialog Back on chrome.back rather than as a footer child (deploy-flow-final-1203 027cb67c15d)', async () => {
  const fixture = await starterHome('https://new-app-chrome-back.test');
  const chromes: Array<Record<string, unknown>> = [];
  const screen = await renderScreen(
    <NewAppScreen
      onClose={() => {}}
      startOn="describe"
      setChrome={(chrome) => {
        if (chrome && typeof chrome === 'object') chromes.push(chrome as Record<string, unknown>);
      }}
    />,
  );
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('newApp.auto.description')).not.toBeNull());
    const latest = chromes[chromes.length - 1]!;
    const back = latest.back as { testID?: string; title?: string; onPress?: () => void } | undefined;
    expect(back?.testID).toBe('newApp.back');
    expect(typeof back?.onPress).toBe('function');
  } finally {
    await screen.unmount();
    await fixture.dispose();
  }
});
