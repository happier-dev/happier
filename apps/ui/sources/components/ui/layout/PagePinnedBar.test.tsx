import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StyleSheet, View } from 'react-native';
import { KeyboardStickyFooter } from '@/components/ui/keyboardAvoidance/KeyboardStickyFooter';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useBottomFooterExtent } from '@/modal/components/card/bottomFooterExtent';
import { ModalBoundaryProvider } from '@/modal/context/ModalBoundaryContext';
import { VisibleModalIdContext } from '@/modal/context/ModalContentIdContext';
import {
    SessionCockpitBottomChromeHeightContext,
    SessionCockpitChromeRegistryProvider,
    useReportSessionCockpitPageFloatingCover,
} from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const boundary = vi.hoisted(() => ({ platform: 'web', width: 1280 }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { get OS() { return boundary.platform; }, select: (values: Record<string, unknown>) => values[boundary.platform] ?? values.default },
    Dimensions: {
        get: () => ({ width: boundary.width, height: 844, scale: 1, fontScale: 1 }),
        addEventListener: () => ({ remove: () => undefined }),
    },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The device's home-indicator inset is the platform boundary.
// The native safe-area boundary: the page's insets, and its context for readers that tolerate no provider.
vi.mock('react-native-safe-area-context', async () => {
    const ReactModule = await import('react');
    return {
        useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
        SafeAreaInsetsContext: ReactModule.createContext(null),
    };
});

const { PagePinnedBar } = await import('./PagePinnedBar');

afterEach(() => { Object.assign(boundary, { platform: 'web', width: 1280 }); standardCleanup(); });

async function bottomPadding(input: Readonly<{ chromeHeight: number; inModal?: boolean }>): Promise<number> {
    const bar = (
        <SessionCockpitBottomChromeHeightContext.Provider value={input.chromeHeight}>
            <PagePinnedBar testID="bar" />
        </SessionCockpitBottomChromeHeightContext.Provider>
    );
    const screen = await renderScreen(input.inModal ? <ModalBoundaryProvider>{bar}</ModalBoundaryProvider> : bar);
    return Number(StyleSheet.flatten(screen.findByTestId('bar')!.props.style)?.paddingBottom);
}

describe('PagePinnedBar', () => {
    it('keeps an embedded row above the deepest cover once, with its own inset in a modal', async () => {
        function Cover() {
            const report = useReportSessionCockpitPageFloatingCover(true);
            React.useEffect(() => { report(84); }, [report]);
            return null;
        }
        async function render(inModal: boolean) {
            const bar = <PagePinnedBar appearance="embedded" testID="embedded" style={{ paddingVertical: 9 }}>
                <PagePinnedBar testID="nested" />
            </PagePinnedBar>;
            const screen = await renderScreen(
                <SessionCockpitChromeRegistryProvider>
                    <Cover />
                    <SessionCockpitBottomChromeHeightContext.Provider value={60}>
                        <View testID="page">{inModal ? <ModalBoundaryProvider>{bar}</ModalBoundaryProvider> : bar}</View>
                    </SessionCockpitBottomChromeHeightContext.Provider>
                </SessionCockpitChromeRegistryProvider>,
            );
            let room = 0;
            for (let node = screen.findHostByTestId('embedded'); node && node.props.testID !== 'page'; node = node.parent) {
                if (typeof node.type !== 'string') continue;
                const style = StyleSheet.flatten(node.props.style);
                room += style?.paddingBottom ?? style?.paddingVertical ?? 0;
            }
            return { room, nestedRoom: StyleSheet.flatten(screen.findByTestId('nested')!.props.style).paddingBottom };
        }
        expect(await render(false)).toEqual({ room: 9 + 84, nestedRoom: 12 });
        expect(await render(true)).toEqual({ room: 9, nestedRoom: 34 });
    });

    it.each(['web', 'ios', 'android'])('keeps raw sticky-footer actions above measured cockpit chrome without doubling a nested page bar on %s', async platform => {
        boundary.platform = platform;
        const renderFooter = (pageBar: boolean, inModal = false) => {
            const footer = <KeyboardStickyFooter testID="sticky" style={{ paddingVertical: 12 }}>
                {pageBar ? <PagePinnedBar testID="bar" /> : <View testID="action" />}
            </KeyboardStickyFooter>;
            return <SessionCockpitBottomChromeHeightContext.Provider value={84}>
                {inModal ? <ModalBoundaryProvider>{footer}</ModalBoundaryProvider> : footer}
            </SessionCockpitBottomChromeHeightContext.Provider>;
        };
        const raw = await renderScreen(renderFooter(false));
        expect(StyleSheet.flatten(raw.findByTestId('sticky')!.props.style).paddingBottom).toBe(96);
        const nested = await renderScreen(renderFooter(true));
        expect(StyleSheet.flatten(nested.findByTestId('sticky')!.props.style).paddingBottom).toBe(96);
        expect(StyleSheet.flatten(nested.findByTestId('bar')!.props.style).paddingBottom).toBe(12);
        const modal = await renderScreen(renderFooter(false, true));
        expect(StyleSheet.flatten(modal.findByTestId('sticky')!.props.style).paddingBottom ?? 12).toBe(12);
        const nestedModal = await renderScreen(
            <SessionCockpitBottomChromeHeightContext.Provider value={84}>
                <KeyboardStickyFooter>
                    <ModalBoundaryProvider><PagePinnedBar testID="modal-bar" /></ModalBoundaryProvider>
                </KeyboardStickyFooter>
            </SessionCockpitBottomChromeHeightContext.Provider>,
        );
        expect(StyleSheet.flatten(nestedModal.findByTestId('modal-bar')!.props.style).paddingBottom).toBe(34);
    });
    it('keeps its actions above a floating tab bar by the bar\'s measured height', async () => {
        const clear = await bottomPadding({ chromeHeight: 0 });
        expect(await bottomPadding({ chromeHeight: 84 })).toBeGreaterThanOrEqual(84);
        // Reserving the chrome replaces the safe-area clearance (the tab bar already carries it).
        expect(await bottomPadding({ chromeHeight: 84 })).toBeLessThan(84 + clear);
    });

    it('clears the system safe area when no tab bar overlays the page', async () => {
        expect(await bottomPadding({ chromeHeight: 0 })).toBe(34);
    });

    it('does not reserve a tab bar that a modal covers', async () => {
        expect(await bottomPadding({ chromeHeight: 84, inModal: true })).toBe(34);
    });

    it('spans the page gutter it stands in, so the pinned bar meets the window edges', async () => {
        // Live READY172 (390): a plugin page's pinned footer stood inside the page gutter, inset twice on each side,
        // and its primary truncated ("Fix with Cla…") beside the folded More.
        const { PagePinnedBarGutterContext } = await import('./PagePinnedBar');
        const screen = await renderScreen(
            <PagePinnedBarGutterContext.Provider value={16}><PagePinnedBar testID="bar" /></PagePinnedBarGutterContext.Provider>,
        );
        expect(StyleSheet.flatten(screen.findByTestId('bar')!.props.style).marginHorizontal).toBe(-16);
        const plain = await renderScreen(<PagePinnedBar testID="plain-bar" />);
        expect(StyleSheet.flatten(plain.findByTestId('plain-bar')!.props.style).marginHorizontal ?? 0).toBe(0);
    });

    it('keeps a page footer\'s actions above the docked New session card that covers the page bottom', async () => {
        // VC p298 (repo-dev 390): New App's Continue stood under the open docked composer, which reports what it
        // covers of the page from the page's bottom edge; only page scrollers reserved it, so the pinned footer
        // stayed beneath the card.
        function DockedCard(props: Readonly<{ cover: number }>) {
            const report = useReportSessionCockpitPageFloatingCover(true);
            React.useEffect(() => { report(props.cover); }, [props.cover, report]);
            return null;
        }
        const page = (inModal: boolean) => (
            <SessionCockpitChromeRegistryProvider>
                <DockedCard cover={160} />
                <SessionCockpitBottomChromeHeightContext.Provider value={84}>
                    {inModal ? (
                        <ModalBoundaryProvider>
                            <KeyboardStickyFooter testID="modal-sticky" style={{ paddingVertical: 12 }}><PagePinnedBar testID="modal-bar" /></KeyboardStickyFooter>
                        </ModalBoundaryProvider>
                    ) : (
                        <KeyboardStickyFooter testID="sticky" style={{ paddingVertical: 12 }}><PagePinnedBar testID="bar" /></KeyboardStickyFooter>
                    )}
                </SessionCockpitBottomChromeHeightContext.Provider>
            </SessionCockpitChromeRegistryProvider>
        );
        const screen = await renderScreen(page(false));
        // The card reaches higher than the tab bar, so the footer clears the card once and its bar adds nothing.
        expect(StyleSheet.flatten(screen.findByTestId('sticky')!.props.style).paddingBottom).toBe(12 + 160);
        expect(StyleSheet.flatten(screen.findByTestId('bar')!.props.style).paddingBottom).toBe(12);
        // A dialog's footer is never under the page's card.
        const modal = await renderScreen(page(true));
        expect(StyleSheet.flatten(modal.findByTestId('modal-sticky')!.props.style).paddingBottom ?? 12).toBe(12);
    });

    it('tells a notice how far the bar on screen reaches up, what stands under it counted once', async () => {
        let reach = 0;
        const Reach = () => { reach = useBottomFooterExtent(); return null; };
        async function reached(bar: React.ReactNode, modal: string | null = null) {
            const screen = await renderScreen(<VisibleModalIdContext.Provider value={modal}>
                <SessionCockpitBottomChromeHeightContext.Provider value={84}>{bar}<Reach /></SessionCockpitBottomChromeHeightContext.Provider>
            </VisibleModalIdContext.Provider>);
            await act(async () => { screen.findByTestId('bar')!.props.onLayout({ nativeEvent: { layout: { height: 150 } } }); });
            const result = reach;
            await screen.unmount();
            return result;
        }
        // Its own padding clears the tab bar; inside a sticky footer that footer does.
        expect(await reached(<PagePinnedBar testID="bar" />)).toBe(150);
        expect(await reached(<KeyboardStickyFooter><PagePinnedBar testID="bar" /></KeyboardStickyFooter>)).toBe(150 + 84);
        // A pane's bar stands at the foot of the window only on a phone, where the pane is the page.
        expect(await reached(<PagePinnedBar testID="bar" appearance="embedded" />)).toBe(0);
        Object.assign(boundary, { platform: 'ios', width: 390 });
        expect(await reached(<PagePinnedBar testID="bar" appearance="embedded" />)).toBe(150 + 84);
        // A page kept behind the one on screen, or behind a dialog, holds nothing.
        expect(await reached(<PluginSurfaceFocusEligibilityProvider active={false}><PagePinnedBar testID="bar" /></PluginSurfaceFocusEligibilityProvider>)).toBe(0);
        expect(await reached(<PagePinnedBar testID="bar" />, 'dialog')).toBe(0);
        expect(reach).toBe(0);
    });
});
