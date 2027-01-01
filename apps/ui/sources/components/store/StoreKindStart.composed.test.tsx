import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import type { RegistrySourceV1 } from '@happier-dev/protocol/registries';
import { installPromptRegistriesCommonModuleMocks, promptRegistriesRouterPushSpy } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';

vi.mock('@/components/ui/popover/measure', () => ({ measureInWindow: async () => ({ x: 0, y: 0, width: 800, height: 600 }) }));
installPromptRegistriesCommonModuleMocks({ storage: original => original() });
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const { createPlainPromptLibraryCatalogHomeFixture } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { Directory } = await import('./StoreKindPage');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { resolveCompactAppDestinations, resolveDestinationRefFromHref } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
const { WorkspaceRouteBody } = await import('@/app/(app)/plugins/index');
const { readCrewDraft } = await import('@/components/settings/crews/useOpenCrewDraft');

let dispose: (() => Promise<void>) | null = null;
afterEach(async () => { await standardCleanup(); await dispose?.(); dispose = null; });

/** The Store page a new person opens: a Home with no catalogs added and no computer. */
async function openStore(path: string, name: string, answers: Readonly<{ sources?: readonly RegistrySourceV1[];
    external?: (url: string) => Promise<Response | null> }> = {}) {
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(`https://store-start-${name}.test`,
        { key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [...answers.sources ?? []] } }, 'updated',
        { handleExternalRequest: async url => await answers.external?.(url) ?? Response.json({ error: 'not_found' }, { status: 404 }) });
    dispose = () => fixture.dispose();
    promptRegistriesRouterPushSpy.mockClear();
    const destinations = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
    const target = resolveDestinationRefFromHref(destinations, path)!;
    const content = {};
    const navigation = { push: promptRegistriesRouterPushSpy, replace() {}, back() {}, setParams: vi.fn() };
    const screen = await renderScreen(<DestinationInstanceHost tabId="store" ref={target} pathname="/plugins" focused visible navigation={navigation}>
        <AppPaneProvider><WorkspaceRouteBody /></AppPaneProvider>
    </DestinationInstanceHost>, { createNodeMock: node => node.type === 'ScrollView'
        ? { getInnerViewRef: () => content, scrollTo: () => {} } : node.type === 'View' ? {} : null });
    const layOut = () => act(async () => {
        for (const node of screen.root.findAll(candidate => typeof candidate.type === 'string' && typeof candidate.props.onLayout === 'function')) {
            node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 900 } } });
        }
    });
    const shelf = () => screen.findAllByType(Directory).find(node => node.props.label === 'botTemplates.fromHappier')?.props.rows ?? [];
    return { screen, fixture, layOut, shelf, navigation };
}

it('shows a new person the workflows that ship with the App and opens one', async () => {
    const { screen, layOut, shelf } = await openStore('/plugins?view=kind&kind=workflow', 'workflow');
    await layOut();
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.kind.workflow.bundled')).toBeTruthy());
    // One that only continues a Session already open ("Keep going until done") is not offered on its own.
    expect(shelf().map(row => row.key)).toEqual(['builtin:review-and-converge', 'builtin:open-a-pull-request',
        'builtin:review-pull-request', 'builtin:plan-with-a-panel', 'builtin:parallel-implementations', 'builtin:repository-review',
        'builtin:fresh-opinions', 'builtin:answer-and-review', 'builtin:debate', 'builtin:improve-through-experiments']);
    expect(shelf().every(row => row.description)).toBe(true);
    await act(async () => shelf()[0]!.open());
    expect(promptRegistriesRouterPushSpy).toHaveBeenLastCalledWith('/workflows/builtin%3Areview-and-converge');
    // The catalogs answer with nothing: a filled shelf leaves nothing to excuse.
    await waitForHomeGovernance(() => expect(screen.findAllByType(Directory).every(node => !node.props.list.loading)).toBe(true));
    expect(screen.findByTestId('store.kind.workflow.empty')).toBeFalsy();
});

it('narrows the shelf with the page search and says so when nothing matches', async () => {
    const { screen, layOut, shelf } = await openStore('/plugins?view=kind&kind=workflow&q=openAPullRequest', 'search');
    await layOut();
    await waitForHomeGovernance(() => expect(shelf().map(row => row.key)).toEqual(['builtin:open-a-pull-request']));
    expect(screen.findByTestId('store.kind.workflow.empty')).toBeFalsy();
});

it('offers the four Crews that ship with the App and opens one as an unsaved Crew', async () => {
    const { screen, fixture, layOut, shelf } = await openStore('/plugins?view=kind&kind=crew', 'crew');
    await layOut();
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.kind.crew.bundled')).toBeTruthy());
    expect(shelf().map(row => row.title)).toEqual(['Dev crew', 'Bug squad', 'Research', 'Release review']);
    await act(async () => shelf()[1]!.open());
    const href = promptRegistriesRouterPushSpy.mock.lastCall![0];
    expect(href.pathname).toBe('/settings/crews/new');
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    expect(readCrewDraft(href.params.crewDraftId, getActiveServerAccountScope()!)?.crew.name).toBe('Bug squad');
    expect(fixture.requests.some(request => request.method === 'POST' && request.path === '/v1/artifacts')).toBe(false);
});

it.each([
    ['role', '/settings/roles/new'], ['board', '/boards'], ['designSystem', '/plugins/happier.design/design-home'],
    ['promptBundle', '/settings/skills/new'], ['approvalProfile', '/settings/actions'],
] as const)('invites a new person to a first %s where one is made', async (kind, href) => {
    const { screen, layOut } = await openStore(`/plugins?view=kind&kind=${kind}`, `invite-${kind.toLowerCase()}`);
    await layOut();
    await waitForHomeGovernance(() => expect(screen.findByTestId(`store.kind.${kind}.start`)).toBeTruthy());
    expect(screen.getTextContent()).toContain(`capabilities.store.startHere.invite.${kind}`);
    expect(screen.getTextContent()).not.toContain('capabilities.store.emptyTitle');
    await screen.pressByTestIdAsync(`store.kind.${kind}.start`);
    expect(promptRegistriesRouterPushSpy).toHaveBeenLastCalledWith(href);
});

it('lists the plugins already part of the App with nothing to install, and opens one on its page', async () => {
    const { screen, layOut, shelf, navigation } = await openStore('/plugins?view=kind&kind=plugin', 'plugin');
    await layOut();
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.kind.plugin.bundled')).toBeTruthy());
    expect(shelf().map(row => row.key)).toContain('included|happier.linear');
    expect(shelf().every(row => row.addable === false && row.description)).toBe(true);
    await act(async () => shelf().find(row => row.key === 'included|happier.linear')!.open());
    // Its page opens beside the list here, where there is room for a pane.
    expect(navigation.setParams).toHaveBeenLastCalledWith(expect.objectContaining({ plugin: 'happier.linear' }));
});

it('finds what ships with the App in the Store search too', async () => {
    const { screen, layOut } = await openStore('/plugins?view=search&q=squad', 'store-search');
    await layOut();
    await waitForHomeGovernance(() => expect(screen.findAllByType(Directory).flatMap(node => node.props.rows).map(row => row.title)).toContain('Bug squad'));
});

it('hides a theme under Light or Dark only once its modes are known not to fit, reading no more than the cards already do', async () => {
    const indexUrl = 'https://themes-by-mode.example.test/index.json';
    const sourceId = deriveMarketplaceSourceId(indexUrl);
    const late = createDeferred<void>();
    const reads: string[] = [];
    const modes: Readonly<Record<string, readonly ('light' | 'dark')[]>> = { both: ['light', 'dark'], night: ['dark'], late: ['dark'] };
    // As Open VSX lists them: only a theme's own content says which modes it has.
    const { screen, layOut } = await openStore('/plugins?view=kind&kind=theme', 'theme-modes', {
        sources: [{ id: sourceId, title: 'Themes', url: indexUrl, format: 'happier-catalog', kinds: ['theme'], enabled: true, addedAt: 1 }],
        external: async url => {
            if (url === indexUrl) return Response.json({ source: { id: sourceId, title: 'Themes', sourceUrl: indexUrl, kind: 'user' },
                freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [], picks: [], diagnostics: [],
                themes: Object.keys(modes).map(itemId => ({ itemId, title: itemId, version: '1.0.0',
                    listing: { includes: modes[itemId]!.map(mode => ({ key: mode, label: mode })) },
                    contentUrl: `https://themes-by-mode.example.test/${itemId}.json` })) });
            const itemId = Object.keys(modes).find(id => url === `https://themes-by-mode.example.test/${id}.json`);
            if (!itemId) return null;
            reads.push(itemId);
            if (itemId === 'late') await late.promise;
            return Response.json({ themes: modes[itemId]!.map(mode => ({ key: mode, label: mode, mode, document: { schemaVersion: 1,
                id: `${itemId}-${mode}`, name: itemId, createdAt: '2026-11-17', updatedAt: '2026-11-17', base: { light: 'light', dark: 'dark' },
                overrides: { light: {}, dark: {} }, assetAppearance: mode } })) });
        },
    });
    const shown = () => screen.findAllByType(Directory)[0]?.props.rows.map((row: { title: string }) => row.title) ?? [];
    await layOut();
    await waitForHomeGovernance(() => expect(shown()).toEqual(['both', 'night', 'late']));
    await layOut();
    await waitForHomeGovernance(() => expect([...reads].sort()).toEqual(['both', 'late', 'night']));

    await screen.pressByTestIdAsync('store.theme.modes.light');
    await waitForHomeGovernance(() => expect(shown()).toEqual(['both', 'late']));
    await act(async () => late.resolve());
    await waitForHomeGovernance(() => expect(shown()).toEqual(['both']));
    await screen.pressByTestIdAsync('store.theme.modes.dark');
    expect(shown()).toEqual(['both', 'night', 'late']);
    expect([...reads].sort()).toEqual(['both', 'late', 'night']);
});

it.each(['theme', 'prompt', 'designTemplate'] as const)('tells a chosen catalog that failed from one that has no %s', async kind => {
    const { APP_HAPPIER_COMMUNITY_SOURCE: community } = await import('@/registries/appRegistrySources');
    let status = 503;
    const filters = encodeURIComponent(JSON.stringify({ source: { include: [community.id], exclude: [] } }));
    const { screen, layOut, navigation } = await openStore(`/plugins?view=kind&kind=${kind}&filters=${filters}`, `chosen-${kind.toLowerCase()}`, {
        external: async url => url === community.url ? new Response(null, { status }) : null,
    });
    await layOut();
    await waitForHomeGovernance(() => expect(screen.findByTestId(`store.kind.${kind}.failure.retry`)).toBeTruthy());
    expect(screen.getTextContent()).toContain('promptLibrary.registriesStatus.unreachableSource');
    expect(screen.findByTestId(`store.kind.${kind}.empty`)).toBeFalsy();

    // A Home without a Community catalog answers 404: nothing failed, and Retry couldn't change it.
    status = 404;
    await screen.pressByTestIdAsync(`store.kind.${kind}.failure.retry`);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`store.kind.${kind}.empty`)).toBeTruthy());
    expect(screen.findByTestId(`store.kind.${kind}.failure.retry`)).toBeFalsy();
    expect(screen.getTextContent()).toContain('storeInstalled.noMatchFilters');
    expect(screen.getTextContent()).not.toContain('capabilities.store.emptyBody');
    await screen.pressByTestIdAsync(`store.kind.${kind}.empty.clear`);
    expect(navigation.setParams).toHaveBeenLastCalledWith(expect.objectContaining({ filters: undefined }));
});
