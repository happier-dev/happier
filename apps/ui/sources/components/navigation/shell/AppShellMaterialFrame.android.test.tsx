import * as React from 'react';
import { View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { act } from 'react-test-renderer';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import type { PopoverRenderProps } from '@/components/ui/popover/_types';
import Color from 'color';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen, flattenTestStyle, standardCleanup } from '@/dev/testkit';

const viewport = { width: 1280, height: 800, scale: 1, fontScale: 1 };
const zeroInsets = { top: 0, bottom: 0, left: 0, right: 0 };
const tabletInsets = { ...zeroInsets, top: 24, bottom: 60 };
const keyboard = vi.hoisted(() => ({
    onEnd: undefined as ((event: { height: number; progress: number }) => void) | undefined,
}));

vi.mock('react-native-keyboard-controller', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-native-keyboard-controller')>(),
    useKeyboardHandler: (handlers: { onEnd: typeof keyboard.onEnd }) => { keyboard.onEnd = handlers.onEnd; },
    useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }),
}));

// Native renderer and OS material SDKs are the system boundaries.
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' }, {
        useWindowDimensions: () => viewport,
        Dimensions: { get: () => viewport, addEventListener: () => ({ remove() {} }) },
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false }));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

// Cold runtime-graph loading is collection work, outside the mounted behavior budget.
await import('./AppShellMaterialFrame');

describe('native shell material planes', () => {
    it('leaves the native content plane clear over a band even when Reduce Transparency makes surfaces solid', async () => {
        const { AppShellMaterialPlane } = await import('./appShellMaterialPlane');
        const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
        const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ atmosphereBehind: 'band', reduceTransparency: true }}>
            <AppShellMaterialPlane group="content" color="#112233" translucentColor="#112233" testID="content-plane" style={{ flex: 1 }}>
                <View />
            </AppShellMaterialPlane>
        </GlassRuntimeEnvironmentProvider>);
        expect(flattenTestStyle(screen.findHostByTestId('content-plane')!.props.style).backgroundColor).toBe('transparent');
        standardCleanup();
    });
    it('renders one sidebar tint and resolves Reduce Transparency to the exact solid color', async () => {
        const { AppShellMaterialFrame } = await import('./AppShellMaterialFrame');
        const { GlassMaterialSettingsProvider } = await import('@/components/ui/glass/useGlassMaterialSettings');
        const { GlassRuntimeEnvironmentProvider } = await import('@/components/ui/glass/glassRuntimeEnvironment');
        const { glassPresetMaterials } = await import('@/components/ui/glass/glassMaterial');
        const { useUnistyles } = await import('react-native-unistyles');
        const { theme } = useUnistyles();
        try {
            for (const reduceTransparency of [false, true]) {
                const screen = await renderScreen(<GlassRuntimeEnvironmentProvider value={{ reduceTransparency }}>
                    <GlassMaterialSettingsProvider value={{ glassBlurEnabled: true, glassSurfaceMaterials: glassPresetMaterials('everywhere') }}>
                        <AppShellMaterialFrame showChrome={false} dragEnabled={false} leftOffsetPx={0} sidebarWidth={320}
                            titleStrip={null} rail={null} column={<View />} peek={null}><View /></AppShellMaterialFrame>
                    </GlassMaterialSettingsProvider>
                </GlassRuntimeEnvironmentProvider>);
                const sidebar = screen.findHostByTestId('navigation-sidebar')!;
                const paint = flattenTestStyle(sidebar.props.style).backgroundColor;
                if (typeof paint !== 'string') throw new Error('Expected the Android material tint to be a color string');
                expect(Color(paint).alpha()).toBeCloseTo(reduceTransparency ? 1 : glassPresetMaterials('everywhere').sidebar.opacity, 2);
                // The column stands on the navigation plane: Reduce Transparency resolves it to the canvas itself.
                if (reduceTransparency) expect(Color(paint).hexa()).toBe(Color(theme.colors.background.canvas).hexa());
                standardCleanup();
            }
        } finally { standardCleanup(); }
    });
});

const { AppShellMaterialFrame } = await import('./AppShellMaterialFrame');
const { Popover } = await import('@/components/ui/popover/Popover');
const { BaseModal } = await import('@/modal/components/BaseModal');
const { AgentContentView } = await import('@/components/sessions/transcript/AgentContentView.native');
const { useComposerKeyboardLayout } = await import('@/components/sessions/keyboardAvoidance/ComposerKeyboardContext');
const { UniversalSearchNativeHost } = await import('@/components/appShell/search/native/UniversalSearchNativeHost');
const { createDefaultDynamicSectionCache } = await import('@/components/ui/selectionList');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { PagePinnedBar } = await import('@/components/ui/layout/PagePinnedBar');
const { publishPresentationNoticeDockExtent } = await import('@/components/sessions/presentation/presentationNotices');
const { useBottomFooterExtent } = await import('@/modal/components/card/bottomFooterExtent');

function frame(children: React.ReactNode, showChrome = true, insets = tabletInsets) {
    return <SafeAreaInsetsContext.Provider value={insets}>
        <AppShellMaterialFrame showChrome={showChrome} dragEnabled={false} leftOffsetPx={0} sidebarWidth={320}
            titleStrip={<View testID="title" />} rail={<View testID="rail" />}
            column={<View testID="column" />} peek={null}>{children}</AppShellMaterialFrame>
    </SafeAreaInsetsContext.Provider>;
}

describe('tablet system bars', () => {
    it('adds no space or bar strips when the window has zero insets', async () => {
        const screen = await renderScreen(frame(<View testID="page" />, true, zeroInsets));
        try {
            const root = screen.findHostByTestId('desktop-main-content-drag-surface')!;
            const style = flattenTestStyle(root.props.style);
            expect(style.paddingTop ?? 0).toBe(0);
            expect(style.paddingBottom ?? 0).toBe(0);
            const windowChildren = root.findAll(node => typeof node.type === 'string').filter(node => {
                let parent = node.parent;
                while (parent && typeof parent.type !== 'string') parent = parent.parent;
                return parent === root;
            });
            // Atmosphere, title, and the row containing the rail, column and page.
            expect(windowChildren).toHaveLength(3);
        } finally { await screen.unmount(); }
    });

    it('reserves the bars for the whole shell and consumes them once inside it', async () => {
        function Page() {
            return React.createElement('PageInsets', { chrome: useChromeSafeAreaInsets(), direct: useSafeAreaInsets() });
        }
        // Read the ordinary native insets first, priming the same-viewport fallback cache.
        const screen = await renderScreen(frame(<Page />, false));
        try {
            expect(screen.findByType('PageInsets').props).toMatchObject({ chrome: tabletInsets, direct: tabletInsets });
            await screen.update(frame(<Page />));
            const root = screen.findHostByTestId('desktop-main-content-drag-surface')!;
            expect.soft(flattenTestStyle(root.props.style)).toMatchObject({ paddingTop: 24, paddingBottom: 60 });
            for (const id of ['title', 'rail', 'column', 'app-shell-content-sheet']) {
                expect(root.findAll(node => node.props.testID === id).length).toBeGreaterThan(0);
            }
            expect(screen.findByType('PageInsets').props).toMatchObject({ chrome: zeroInsets, direct: zeroInsets });
            await screen.update(frame(<Page />, false));
            expect(screen.findByType('PageInsets').props).toMatchObject({ chrome: tabletInsets, direct: tabletInsets });
        } finally { await screen.unmount(); }
    });

    it('stops a window-positioned popover above the taskbar', async () => {
        let bounds: PopoverRenderProps | undefined;
        const screen = await renderScreen(frame(
            <Popover open placement="bottom" flip={false} gap={0} backdrop={false}
                anchor={{ kind: 'rect', rect: { left: 500, top: 600, width: 100, height: 20 } }}
                onRequestClose={() => {}}>
                {value => { bounds = value; return <View />; }}
            </Popover>,
        ));
        try {
            await act(async () => { await flushHookEffects({ cycles: 2, turns: 6, frames: 1 }); });
            expect(bounds).toMatchObject({ placement: 'bottom', maxHeight: 120 });
        } finally { await screen.unmount(); }
    });

    it('keeps the window modal clear of the taskbar', async () => {
        const screen = await renderScreen(frame(
            <BaseModal visible motion="none" placement="center"><View testID="modal-body" /></BaseModal>,
        ));
        try {
            const body = screen.findHostByTestId('modal-body')!;
            const bottomPadding = [];
            for (let node = body.parent; node; node = node.parent) {
                if (typeof node.type !== 'string' || node.props.role === 'dialog') continue;
                if (node.props.testID === 'desktop-main-content-drag-surface') break;
                bottomPadding.push(flattenTestStyle(node.props.style).paddingBottom);
            }
            expect(bottomPadding).toContain(60);
        } finally { await screen.unmount(); }
    });

    it('keeps native Search clear of the taskbar while native metrics are briefly zero', async () => {
        const search = <UniversalSearchNativeHost rootStep={{ id: 'search', title: 'Search', sections: [] }}
            query="" onChangeQuery={() => {}} onSelect={() => {}} onRequestClose={() => {}}
            dynamicSectionCache={createDefaultDynamicSectionCache()} />;
        const screen = await renderScreen(frame(search, false));
        try {
            await screen.update(frame(search, true, zeroInsets));
            const plane = screen.findHostByTestId('universal-search-native-host:plane')!;
            expect(flattenTestStyle(plane.props.style).paddingBottom).toBe(60);
        } finally { await screen.unmount(); }
    });

    it('clears only the part of a docked notice that reaches into the page', async () => {
        function FooterReach() {
            return React.createElement('FooterReach', { height: useBottomFooterExtent() });
        }
        const screen = await renderScreen(frame(<>
            <ItemList testID="notice-page" presentation="page"><View /></ItemList>
            <PagePinnedBar testID="page-actions"><View /></PagePinnedBar>
            <FooterReach />
        </>));
        try {
            await act(async () => { publishPresentationNoticeDockExtent(116); });
            const scroller = screen.findHostByTestId('notice-page')!;
            expect.soft(flattenTestStyle(scroller.props.contentContainerStyle).paddingBottom).toBe(56);
            const footer = screen.findHostByTestId('page-actions')!;
            await act(async () => { footer.props.onLayout({ nativeEvent: { layout: { height: 40 } } }); });
            expect(screen.findByType('FooterReach').props.height).toBe(100);
        } finally {
            await screen.unmount();
            publishPresentationNoticeDockExtent(0);
        }
    });

    it('lifts the composer by the part of the keyboard inside the frame', async () => {
        const seen: { layout: ReturnType<typeof useComposerKeyboardLayout> } = { layout: null };
        function Composer() {
            seen.layout = useComposerKeyboardLayout();
            return <View />;
        }
        const screen = await renderScreen(frame(<AgentContentView input={<Composer />} />));
        try {
            expect(keyboard.onEnd).toBeTypeOf('function');
            await act(async () => { keyboard.onEnd?.({ height: 300, progress: 1 }); });
            expect(seen.layout?.bottomInset.value).toBe(240);
        } finally { await screen.unmount(); }
    });
});
