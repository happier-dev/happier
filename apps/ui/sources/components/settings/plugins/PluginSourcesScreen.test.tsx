import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import { HAPPIER_PICKS_SOURCE_ID, readRegistrySourcesRecordV1 } from '@happier-dev/protocol/registries';
import type { ExpoRouterParams } from '@/dev/testkit/mocks/router';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';

// The router and the device class are the platform adapter boundaries; the page, its route-owned selection and
// the registries view over real registry Actions stay real.
const nav = vi.hoisted(() => ({
    params: {} as ExpoRouterParams,
    replace: vi.fn(),
    device: 'desktop' as 'desktop' | 'phone',
}));
installPromptRegistriesCommonModuleMocks({ storage: original => original(), text: async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock(), router: async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        pathname: '/settings/plugins/sources',
        params: () => nav.params,
        router: { replace: nav.replace },
    }).module });
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@/utils/platform/responsive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return { ...actual, useDeviceType: () => nav.device };
});
const { createRegistrySourcesUiHome } = await import('@/dev/testkit/harness/registrySourcesUiHarness');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
await Promise.all([import('@/auth/storage/tokenStorage'), import('@/sync/domains/server/serverRuntime'),
    import('@/sync/domains/state/storage'), import('@/utils/system/runtimeFetch'),
    import('@/sync/runtime/orchestration/appliedActiveServerRuntime')]);
const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
const { PluginSourcesScreen } = await import('./PluginSourcesScreen');

const page = (showsBack: boolean) => <NavigationTitleChromeProvider showsTitle={showsBack}><PluginSourcesScreen /></NavigationTitleChromeProvider>;
const measure = async (screen: Awaited<ReturnType<typeof renderScreen>>, width: number) => {
    const nodes = screen.root.findAll(node => typeof node.props.onLayout === 'function'
        && typeof node.props.testID === 'string' && node.props.testID.startsWith('settings.plugins.sources'));
    await React.act(async () => {
        for (const node of nodes) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } } });
    });
};

describe('Settings → Plugins → Sources keeps the open source in its route', () => {
    afterEach(() => { nav.params = {}; nav.device = 'desktop'; nav.replace.mockClear(); });
    it('reads a linked source when its pane is shown without focus', async () => {
        const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
        let reads = 0;
        await createRegistrySourcesUiHome('route-wide', { picks: true, handleRequest: async (path, init) => {
            if (path.startsWith('/v1/account/entity-rows/prompt-library') && (init?.method ?? 'GET') === 'GET') reads++;
            return null;
        } });
        nav.params = { source: HAPPIER_PICKS_SOURCE_ID };
        const hosted = (visible: boolean) => <DestinationInstanceContext.Provider value={{
            tabId: 'plugin-sources', ref: { kind: 'settings', params: { source: HAPPIER_PICKS_SOURCE_ID } },
            pathname: '/settings/plugins/sources', stackOwned: true, visible, focused: false, isFocused: () => false,
        }}>{page(false)}</DestinationInstanceContext.Provider>;
        const screen = await renderScreen(hosted(false));
        await measure(screen, 1200);
        expect(reads).toBe(0);
        await screen.update(hosted(true));
        await measure(screen, 1200);
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings.plugins.sources.registries:detail:refresh-now')).not.toBeNull());
        expect(reads).toBeGreaterThan(0);
        expect(screen.findByTestId('settings.plugins.sources.registries:detail:name')).toBeNull();
    });
    it('on a phone shows a linked source as the page with no Back of its own', async () => {
        nav.device = 'phone';
        await createRegistrySourcesUiHome('route-phone', { picks: true });
        nav.params = { source: HAPPIER_PICKS_SOURCE_ID };
        const screen = await renderScreen(page(true));
        await measure(screen, 390);
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings.plugins.sources.registries:detail:refresh-now')).not.toBeNull());
        expect(screen.findByTestId('settings.plugins.sources.registries:detail-pane:back')).toBeNull();
    });
    it('keeps a linked source through a failed Account read and opens it after Retry', async () => {
        nav.device = 'phone';
        let unavailable = true;
        const failedRead = vi.fn();
        const { sourceId } = await createRegistrySourcesUiHome('route-outage', {
            handleRequest: async (path, init) => {
                if (!unavailable || !path.startsWith('/v1/account/entity-rows/prompt-library') || (init?.method ?? 'GET') !== 'GET') return null;
                failedRead();
                return new Response(null, { status: 503 });
            },
        });
        nav.params = { source: sourceId };
        const screen = await renderScreen(page(true));
        await measure(screen, 390);
        await waitForHomeGovernance(() => expect(failedRead).toHaveBeenCalled());
        const retry = 'settings.plugins.sources.registries:unavailable-action';
        await waitForHomeGovernance(() => expect(
            [screen.findByTestId(retry) !== null, nav.replace.mock.calls],
        ).toEqual([true, []]));
        unavailable = false;
        await screen.pressByTestIdAsync(retry);
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings.plugins.sources.registries:detail:name')?.props.value)
            .toBe('Review skills'));
        expect(nav.replace).not.toHaveBeenCalled();
    });

    it('on a phone leaves a removed source for the list', async () => {
        nav.device = 'phone';
        await createRegistrySourcesUiHome('route-stale', { picks: true });
        nav.params = { source: 'removed-source' };
        const screen = await renderScreen(page(true));
        await measure(screen, 390);
        await waitForHomeGovernance(() => expect(nav.replace).toHaveBeenCalledWith('/settings/plugins/sources'));
        expect(screen.findByTestId('settings.plugins.sources.registries:detail:refresh-now')).toBeNull();
    });
    const url = 'https://designs.acme.test/catalog.json';
    const addUrl = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
        const add = 'settings.plugins.sources.registries:add';
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${add}:link`)).not.toBeNull());
        vi.useFakeTimers();
        try {
            await React.act(async () => { screen.changeTextByTestId(`${add}:link`, url); });
            await React.act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally { vi.useRealTimers(); }
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${add}:submit`)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(`${add}:submit`);
    };
    const external = async (candidate: string) => candidate === url ? Response.json({ v: 1, kind: 'happier-catalog', items: [
        { summary: { sourceId: 'acme', kind: 'designTemplate', itemId: 'launch-page', version: '1', title: 'Launch page' } },
        { summary: { sourceId: 'acme', kind: 'workflow', itemId: 'launch-checklist', version: '1', title: 'Launch checklist' } },
    ] }) : null;
    it('adds a catalog of Designs and Workflows with every kind it carries, then lists and opens it', async () => {
        const { home } = await createRegistrySourcesUiHome('route-every-kind', { external });
        nav.params = { source: 'registry:new' };
        const screen = await renderScreen(page(false));
        await measure(screen, 1200);
        await addUrl(screen);
        const added = () => readRegistrySourcesRecordV1(home.read().record.value).sources.find(source => source.url === url);
        await waitForHomeGovernance(() => expect(added()?.kinds).toEqual(['designTemplate', 'workflow']));
        const { id } = added()!;
        await waitForHomeGovernance(() => expect(nav.replace)
            .toHaveBeenCalledWith(`/settings/plugins/sources?source=${encodeURIComponent(id)}`));
        await screen.unmount();
        nav.params = { source: id };
        const detail = await renderScreen(page(false));
        await measure(detail, 1200);
        await waitForHomeGovernance(() => expect(detail.findByTestId('settings.plugins.sources.registries:detail:refresh-now')).not.toBeNull());
        expect(detail.getTextContent()).toContain('designs.acme.test');
    });
    it('re-adds a plugin-only link and extends the same saved source and revision', async () => {
        const id = deriveMarketplaceSourceId(url);
        const { home } = await createRegistrySourcesUiHome('route-more-kinds', { external, source: { id, url, title: 'Acme designs',
            format: 'happier-catalog', kinds: ['plugin'], enabled: false, addedAt: 1 } });
        nav.params = { source: 'registry:new' };
        const screen = await renderScreen(page(false));
        await measure(screen, 1200);
        await addUrl(screen);
        await waitForHomeGovernance(() => expect(readRegistrySourcesRecordV1(home.read().record.value).sources)
            .toEqual([expect.objectContaining({ id, title: 'Acme designs', enabled: false, addedAt: 1,
                kinds: ['plugin', 'designTemplate', 'workflow'] })]));
        const revision = home.read().revision;
        await screen.unmount();
        nav.replace.mockClear();
        nav.params = { source: 'registry:new' };
        const reopened = await renderScreen(page(false));
        await measure(reopened, 1200);
        await addUrl(reopened);
        await waitForHomeGovernance(() => expect(nav.replace)
            .toHaveBeenCalledWith(`/settings/plugins/sources?source=${encodeURIComponent(id)}`));
        expect(home.read().revision).toBe(revision);
    });
});
