import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

const host = vi.hoisted(() => ({ width: 1440, height: 900 }));
const initialStorageState = storage.getState();
function setPanelsEnabled(enabled: boolean) {
    storage.getState().applyLocalSettings({ uiMultiPanePanelsEnabled: enabled }, { persist: false });
}
beforeEach(() => { storage.setState(initialStorageState, true); host.width = 1440; setPanelsEnabled(true); });
afterEach(() => storage.setState(initialStorageState, true));

// Native geometry is the platform boundary; device preferences use the real store.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'android', select: (values: Record<string, unknown>) => values.android ?? values.native ?? values.default },
        View: 'View',
        useWindowDimensions: () => ({ width: host.width, height: host.height }),
    });
});

await import('../AppPaneProvider');
await import('./DetailsPaneHost');

describe('destination details presentation continuity', () => {
    it('ends a native detail on the page edge: no rail stands beside a detail that can host no companion', async () => {
        const { DetailsPaneHost } = await import('./DetailsPaneHost');
        const { AppPaneProvider } = await import('../AppPaneProvider');
        const render = (open: boolean) => <AppPaneProvider><DetailsPaneHost
            main={<div />}
            details={open ? { content: <div /> } : null}
            onCloseDetails={() => {}}
        /></AppPaneProvider>;
        const screen = await renderScreen(render(false));
        expect(screen.findByTestId('pane-action-rail-column')).toBeNull();
        await screen.update(render(true));
        expect(screen.findByTestId('multi-pane-details-docked')).not.toBeNull();
        expect(screen.findByTestId('pane-action-rail-column')).toBeNull();
    });
    it('reserves the rail for a plugin detail from its first paint, and its late companion lands in that slot', async () => {
        const { DetailsPaneSlotHost, useDetailsPaneSlotBinding } = await import('./DetailsPaneSlot');
        const { AppPaneProvider } = await import('../AppPaneProvider');
        const { usePluginDetailNavigation } = await import('@/components/plugins/pages/pluginDetailNavigation');
        const { PANE_ACTION_RAIL_WIDTH } = await import('../PaneActionRailContext');
        const lifetime = {};
        let navigation!: ReturnType<typeof usePluginDetailNavigation>;
        function PluginPage(props: Readonly<{ open: boolean }>) {
            const binding = useDetailsPaneSlotBinding();
            navigation = usePluginDetailNavigation({ identity: 'acme.review/detail', lifetime, scope: null, live: true, presented: true, title: 'Review' });
            return <>{binding?.renderDetailsPane({ open: props.open, title: 'Review 12', children: <div />, onClose: () => {} })}</>;
        }
        const { PresentedDetailNavigationProvider } = await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
        const render = (open: boolean) => <PresentedDetailNavigationProvider><AppPaneProvider>
            <DetailsPaneSlotHost><PluginPage open={open} /></DetailsPaneSlotHost>
        </AppPaneProvider></PresentedDetailNavigationProvider>;
        const screen = await renderScreen(render(false));
        const railWidth = () => {
            const rail = screen.findHostByTestId('pane-action-rail-column');
            return rail === null ? null : flattenTestStyle(rail.props.style).width;
        };
        expect(railWidth()).toBeNull();
        await screen.update(render(true));
        expect(screen.findHostByTestId('plugin-detail-navigation-rail')).toBeNull();
        expect(railWidth()).toBe(PANE_ACTION_RAIL_WIDTH);
        await act(async () => { navigation.owner.setPageNavigation({ navigation: {
            pageKind: { pluginId: 'acme.review', localId: 'detail' }, value: 'overview', items: [
                { value: 'overview', title: 'Overview', kind: 'page', phonePlacement: 'bar' },
                { value: 'notes', title: 'Notes', kind: 'both', companion: { pluginId: 'acme.review', localId: 'notes' }, phonePlacement: 'bar' },
            ],
        } }); });
        expect(screen.findHostByTestId('plugin-detail-navigation-rail')).not.toBeNull();
        expect(railWidth()).toBe(PANE_ACTION_RAIL_WIDTH);
        host.width = 390;
        await screen.update(render(true));
        expect(railWidth()).toBeNull();
    });
    it('preserves an ordinary host hidden main column and action rail without destination-owned content', async () => {
        const { PaneColumnsHost } = await import('../PaneColumnsHost');
        const screen = await renderScreen(<PaneColumnsHost
            main={<div />}
            detailsPane={<div />}
            rightPane={<div />}
            mainHidden
            actionRail={React.createElement('StandaloneRail')}
        />);
        expect(screen.findHostByTestId('multi-pane-main-column')?.props.pointerEvents).toBe('none');
        expect(screen.findByTestId('multi-pane-details-docked')).not.toBeNull();
        expect(screen.findByTestId('multi-pane-right-docked')).not.toBeNull();
        expect(screen.root.findAllByType('StandaloneRail')).toHaveLength(1);
    });

    it('keeps the same visible draft across native tablet, phone geometry, and disabled side panes', async () => {
        const { DetailsPaneHost } = await import('./DetailsPaneHost');
        const { AppPaneProvider } = await import('../AppPaneProvider');
        let mounts = 0;
        function Editor() {
            const [draft, setDraft] = React.useState('');
            React.useEffect(() => { mounts += 1; }, []);
            return React.createElement('DraftEditor', { value: draft, onChangeText: setDraft });
        }
        const tree = () => <AppPaneProvider><DetailsPaneHost
            main={<div />}
            details={{ content: <Editor /> }}
            onCloseDetails={() => {}}
        /></AppPaneProvider>;
        const screen = await renderScreen(tree());
        await act(async () => { screen.root.findByType('DraftEditor').props.onChangeText('Unsubmitted work'); });
        for (const [width, enabled] of [[390, true], [1440, false], [1440, true]] as const) {
            host.width = width;
            await act(async () => { setPanelsEnabled(enabled); });
            await screen.update(tree());
            // Feed the real measured host boundary, as native split-window layout does.
            await act(async () => {
                screen.root.findAllByType('View').find((node) => typeof node.props.onLayout === 'function')!.props.onLayout({ nativeEvent: { layout: { width, height: host.height } } });
            });
            expect(screen.root.findByType('DraftEditor').props.value).toBe('Unsubmitted work');
            expect(mounts).toBe(1);
            if (width === 390 || !enabled) {
                expect(screen.findByTestId('multi-pane-details-modal')?.props.accessibilityViewIsModal).toBe(true);
                expect(screen.root.findAll((node) => node.props.testID === 'multi-pane-details-overlay' && typeof node.props.widthPx === 'number')[0]?.props.widthPx).toBe(width);
                expect(screen.findByTestId('multi-pane-main-underlay')?.props.accessibilityElementsHidden).toBe(true);
            } else {
                expect(screen.findByTestId('multi-pane-details-docked')).not.toBeNull();
            }
        }
    });

    it('heads a details pane retained at full width with Back and no Open as page, and a pane beside the page with Close', async () => {
        const { DetailsPaneHost } = await import('./DetailsPaneHost');
        const { AppPaneProvider } = await import('../AppPaneProvider');
        const { CorePluginUiPresentationScope } = await import('@/components/plugins/surfaces/CorePluginUiPresentationScope');
        const { DetailsPaneOpenAsPageButton } = await import('@happier-dev/plugin-ui/components');
        const closes: string[] = [];
        // The drawn button, not the public component element that carries the same testID.
        const openAsPage = () => screen.root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'listing.openAsPage')[0] ?? null;
        const tree = () => <AppPaneProvider><DetailsPaneHost
            testID="listing"
            main={<div />}
            details={{ header: { title: 'Theme', actions: <CorePluginUiPresentationScope>
                <DetailsPaneOpenAsPageButton testID="listing.openAsPage" accessibilityLabel="Open as page" onPress={() => {}} />
            </CorePluginUiPresentationScope> }, content: <div /> }}
            onCloseDetails={() => { closes.push('closed'); }}
        /></AppPaneProvider>;
        const screen = await renderScreen(tree());
        for (const [width, enabled] of [[390, true], [1440, false], [1440, true]] as const) {
            host.width = width;
            await act(async () => { setPanelsEnabled(enabled); });
            await screen.update(tree());
            const back = screen.findByTestId('listing.header.back');
            const close = screen.findByTestId('listing.header.close');
            if (width === 390 || !enabled) {
                expect(back, `${width}/${enabled}: the full-width pane leads with Back`).not.toBeNull();
                expect(close, `${width}/${enabled}: no second way out beside Back`).toBeNull();
                expect(openAsPage(), `${width}/${enabled}: already a full page`).toBeNull();
                await act(async () => { back!.props.onPress(); });
            } else {
                expect(back).toBeNull();
                expect(close).not.toBeNull();
                expect(openAsPage()).not.toBeNull();
                await act(async () => { close!.props.onPress(); });
            }
        }
        expect(closes, 'Back and Close both close the same detail').toHaveLength(3);
    });

    it('does not admit right or bottom auxiliary content into the destination-only presentation', async () => {
        const { PaneColumnsHost } = await import('../PaneColumnsHost');
        const { useOptionalAppPaneScopeLayout } = await import('../hooks/useAppPaneScopeLayout');
        function LayoutFacts() {
            return React.createElement('LayoutFacts', { layout: useOptionalAppPaneScopeLayout() });
        }
        const mounts = { right: 0, bottom: 0 };
        function Auxiliary(props: Readonly<{ name: 'right' | 'bottom' }>) {
            React.useEffect(() => { mounts[props.name] += 1; }, []);
            return React.createElement('AuxiliaryContent', { name: props.name });
        }
        const tree = () => <PaneColumnsHost
            main={<div />}
            detailsPane={<LayoutFacts />}
            destinationOwnsDetails
            rightPane={<Auxiliary name="right" />}
            bottomPane={<Auxiliary name="bottom" />}
            mainHidden
            actionRail={<div />}
        />;
        const screen = await renderScreen(tree());
        expect(screen.findByTestId('multi-pane-right-docked')).not.toBeNull();
        expect(screen.findByTestId('multi-pane-bottom-dock')).not.toBeNull();
        await act(async () => { setPanelsEnabled(false); });
        await screen.update(tree());
        expect(screen.findByTestId('multi-pane-details-modal')).not.toBeNull();
        expect(screen.root.findAll((node) => node.props.testID === 'multi-pane-details-overlay' && typeof node.props.widthPx === 'number')[0]?.props.widthPx).toBe(1440);
        expect(screen.findByTestId('multi-pane-right-parked')?.props.accessibilityElementsHidden).toBe(true);
        expect(screen.findByTestId('multi-pane-right-modal')).toBeNull();
        expect(screen.findByTestId('multi-pane-bottom-overlay')).toBeNull();
        expect(screen.findByTestId('multi-pane-bottom-parked')?.props.accessibilityElementsHidden).toBe(true);
        expect(mounts).toEqual({ right: 1, bottom: 1 });
        expect(screen.root.findByType('LayoutFacts').props.layout).toMatchObject({
            bottomPresentation: 'hidden',
            mainRegionHeightPx: host.height,
            mainRegionWidthPx: host.width,
        });
    });
});
