import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bridge = vi.hoisted(() => ({
    scheduleOnRNCalls: 0,
    runOnJSCalls: 0,
    skiaCanvasRenders: 0,
    useAnimatedStyleDepsMissing: 0,
    useDerivedValueDepsMissing: 0,
    prepareCalls: 0,
    openCalls: 0,
    flickCalls: 0,
    settings: {
        sessionCockpitSwipeNavigationEnabled: true,
        sessionSwitcherDragUpEnabled: true,
        sessionSwitcherFlickEnabled: true,
        sessionSwitcherHoldToDockEnabled: true,
        workspaceTabsSyncEnabled: true,
        sessionHeaderPullAllTabsEnabled: true,
        visualEffectsLevel: 'subtle',
        animatedNumbers: true,
        contextGaugeStyle: 'gauge',
        tabBarSize: 'regular',
        tabBarShowLabels: true,
    } as Record<string, unknown>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    const phoneWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        Dimensions: { get: () => phoneWindow },
        useWindowDimensions: () => phoneWindow,
    });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

vi.mock('react-native-worklets', () => ({
    scheduleOnRN: (fn: (...args: any[]) => void, ...args: any[]) => {
        bridge.scheduleOnRNCalls += 1;
        return fn(...args);
    },
}));

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock();
    return {
        ...base,
        runOnJS: (fn: (...args: any[]) => void) => (...args: any[]) => {
            bridge.runOnJSCalls += 1;
            return fn(...args);
        },
        useAnimatedStyle: (updater: () => Record<string, unknown>, deps?: unknown[]) => {
            if (deps === undefined) {
                bridge.useAnimatedStyleDepsMissing += 1;
            }
            return base.useAnimatedStyle(updater);
        },
        useDerivedValue: (updater: () => unknown, deps?: unknown[]) => {
            if (deps === undefined) {
                bridge.useDerivedValueDepsMissing += 1;
            }
            return base.useDerivedValue(updater);
        },
    };
});

vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    const base = createReactNativeSkiaMock();
    return {
        ...base,
        Canvas: (props: Record<string, unknown>) => {
            bridge.skiaCanvasRenders += 1;
            return React.createElement('SkiaCanvas', props, props.children as React.ReactNode);
        },
    };
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    useSetting: (key: string) => bridge.settings[key],
});
});

vi.mock('@/components/navigation/mobile/chrome/lateralSwipe/useSessionSwitcher', () => {
    const row = {
        key: 's-next',
        title: 'Next Session',
        subtitle: null,
        status: 'idle',
        section: 'recent',
        target: { kind: 'session', sessionId: 's-next', serverId: 'srv-1', tabId: null },
    };
    const stableSwitcher = {
        prepare: () => {
            bridge.prepareCalls += 1;
            return {
                rows: { up: [row], next: [row], previous: [] },
                sources: { up: 'recent', next: 'list', previous: 'list' },
                current: row,
                tabsSynced: false,
                flickOrder: { rows: [row], index: 0, cycle: false },
            };
        },
        open: () => {
            bridge.openCalls += 1;
        },
        flick: () => {
            bridge.flickCalls += 1;
            return null;
        },
        step: () => false,
    };
    return {
        useSessionSwitcher: () => stableSwitcher,
    };
});

const { SessionSwitcherBand } = await import(
    '@/components/navigation/mobile/chrome/lateralSwipe/SessionSwitcherBand'
);
const { SessionCockpitChromeRegistryProvider } = await import(
    '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry'
);

describe('W31-D Native Mobile Pass 4 — Gestures, Worklet Bridge & Render Lightness Cost Contracts', () => {
    beforeEach(() => {
        bridge.scheduleOnRNCalls = 0;
        bridge.runOnJSCalls = 0;
        bridge.skiaCanvasRenders = 0;
        bridge.useAnimatedStyleDepsMissing = 0;
        bridge.useDerivedValueDepsMissing = 0;
        bridge.prepareCalls = 0;
        bridge.openCalls = 0;
        bridge.flickCalls = 0;
    });

    afterEach(async () => {
        await standardCleanup();
    });

    it('SessionSwitcherBand: 0 mount JSI crossings and 0 prepare() crossings across 10 ordinary tab taps (still prepares on real pan start)', async () => {
        bridge.settings.sessionCockpitSwipeNavigationEnabled = true;
        bridge.settings.sessionSwitcherDragUpEnabled = true;
        bridge.settings.sessionSwitcherFlickEnabled = true;
        bridge.settings.sessionSwitcherHoldToDockEnabled = true;

        const screen = await renderScreen(
            <SessionCockpitChromeRegistryProvider>
                <SessionSwitcherBand sessionId="s-1" serverId="srv-1">
                    <React.Fragment />
                </SessionSwitcherBand>
            </SessionCockpitChromeRegistryProvider>,
        );

        // Mount must not cross JSI via useAnimatedReaction(index.value) with previous === null.
        expect(bridge.scheduleOnRNCalls).toBe(0);
        expect(bridge.prepareCalls).toBe(0);

        const detector = screen.findByType('GestureDetector');
        const pan = detector.props.gesture.gestures[0];

            // 10 ordinary taps on bottom tabs trigger onBegin + onFinalize (pan never activates).
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    pan.__handlers.onBegin?.();
                    pan.__handlers.onFinalize?.({}, false);
                }
            });

            expect(bridge.prepareCalls).toBe(0);
            expect(bridge.scheduleOnRNCalls).toBe(0);

            // A real upward drag activates onStart and prepares once.
            await act(async () => {
                pan.__handlers.onBegin?.();
                pan.__handlers.onStart?.({ translationX: 0, translationY: -24, absoluteY: 700 });
            });
            expect(bridge.prepareCalls).toBe(1);

        await screen.unmount();
    });

    it('useSessionInlineDrag: 0 scheduleOnRN crossings across 15 non-drag taps/cancels and explicit useAnimatedStyle deps', async () => {
        const { useSessionInlineDrag } = await import('@/components/sessions/shell/useSessionInlineDrag');
        const { TREE_DROP_OVERLAY_KIND_NONE } = await import('@/components/ui/treeDragDrop');

        const overlayShared: Parameters<typeof useSessionInlineDrag>[0]['overlayShared'] = {
            overlayVisible: { value: 0 },
            overlayKind: { value: TREE_DROP_OVERLAY_KIND_NONE },
            overlayTop: { value: 0 },
            overlayHeight: { value: 0 },
            overlayLeft: { value: 0 },
            overlayRight: { value: 0 },
            overlayDepth: { value: 0 },
        };

        const hook = await renderHook(() => useSessionInlineDrag({
            sessionKey: 'srv:s1',
            groupKey: 'g1',
            overlayShared,
            onDragStart: () => {},
            resolveDropResult: () => ({
                result: { instruction: { kind: 'idle' }, visual: { kind: 'none' } },
                geometry: { kind: 'none' },
            }),
            onDropResult: () => {},
        }));

        expect(bridge.useAnimatedStyleDepsMissing).toBe(0);

        const gesture = hook.getCurrent().gesture as unknown as {
            __handlers: Record<string, (...args: any[]) => void>;
        };

        // 15 taps / scroll-cancels on a session row must cross JSI 0 times.
        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                gesture.__handlers.onFinalize?.();
                gesture.__handlers.onTouchesCancelled?.();
            }
        });
        expect(bridge.scheduleOnRNCalls).toBe(0);

        // Even pan onStart (before first update) clears overlay on UI thread without scheduleOnRN.
        overlayShared.overlayVisible.value = 1;
        await act(async () => {
            gesture.__handlers.onStart?.();
        });
        expect(overlayShared.overlayVisible.value).toBe(0);
        expect(bridge.scheduleOnRNCalls).toBe(0);

        await hook.unmount();
    });

    it('SessionHeaderPullHost: 0 mount JSI crossings and skips mounting SessionHeaderPullHint when pull is disabled', async () => {
        const { SessionHeaderPullHost } = await import('@/components/sessions/shell/SessionHeaderPull');

        bridge.settings.sessionHeaderPullAllTabsEnabled = true;
        const screen = await renderScreen(
            <SessionHeaderPullHost onOpen={() => {}} hintTop={44}>
                <React.Fragment />
            </SessionHeaderPullHost>,
        );
        expect(bridge.scheduleOnRNCalls).toBe(0);
        expect(screen.findAllByTestId('session-header-pull-hint')).toHaveLength(1);
        await screen.unmount();

        bridge.settings.sessionHeaderPullAllTabsEnabled = false;
        const disabled = await renderScreen(
            <SessionHeaderPullHost onOpen={() => {}} hintTop={44}>
                <React.Fragment />
            </SessionHeaderPullHost>,
        );
        expect(disabled.findAllByTestId('session-header-pull-hint')).toHaveLength(0);
        await disabled.unmount();
    });

    it('ContextGauge: 0 mount runOnJS crossings and explicit useAnimatedStyle deps', async () => {
        const { ContextGauge } = await import('@/components/instrument/gauge/ContextGauge');
        const screen = await renderScreen(<ContextGauge usedPct={25} size={20} testID="cg-cost" />);
        expect(bridge.runOnJSCalls).toBe(0);
        expect(bridge.useAnimatedStyleDepsMissing).toBe(0);
        await screen.unmount();
    });

    it('TreeDropOverlay: keeps Function export, passes explicit useAnimatedStyle deps, and keeps line/outline visual prop identity stable across parent re-renders', async () => {
        const { TreeDropOverlay } = await import('@/components/ui/treeDragDrop/ui/TreeDropOverlay');
        const { TREE_DROP_OVERLAY_KIND_NONE } = await import('@/components/ui/treeDragDrop/ui/treeDropOverlayTypes');

        expect(typeof TreeDropOverlay).toBe('function');

        const shared: React.ComponentProps<typeof TreeDropOverlay>['shared'] = {
            overlayVisible: { value: 0 },
            overlayKind: { value: TREE_DROP_OVERLAY_KIND_NONE },
            overlayTop: { value: 0 },
            overlayHeight: { value: 0 },
            overlayLeft: { value: 0 },
            overlayRight: { value: 0 },
            overlayDepth: { value: 0 },
        };

        let bump: React.Dispatch<React.SetStateAction<number>> | null = null;
        function Host() {
            const [, setTick] = React.useState(0);
            bump = setTick;
            return <TreeDropOverlay shared={shared} indentPx={8} testID="tdo-cost" />;
        }

        const screen = await renderScreen(<Host />);
        expect(bridge.useAnimatedStyleDepsMissing).toBe(0);

        const initialLineHost = screen.findByTestId('tdo-cost-line');
        const initialLineChildVisual = initialLineHost?.children[0] && typeof initialLineHost.children[0] === 'object'
            ? (initialLineHost.children[0] as any).props?.visual
            : undefined;
        await act(async () => {
            bump?.((n) => n + 1);
            bump?.((n) => n + 1);
        });
        const nextLineHost = screen.findByTestId('tdo-cost-line');
        const nextLineChildVisual = nextLineHost?.children[0] && typeof nextLineHost.children[0] === 'object'
            ? (nextLineHost.children[0] as any).props?.visual
            : undefined;
        expect(Object.is(initialLineChildVisual, nextLineChildVisual)).toBe(true);
        await screen.unmount();
    });

    it('CockpitTabBar scrolling track keeps ScrollView onScroll & onContentSizeChange handler identity stable across parent commits', async () => {
        const { CockpitTabBarView } = await import('@/components/navigation/mobile/chrome/bars/CockpitTabBar');
        const tabs = [
            { id: 'chat', label: 'Chat', icon: 'chat-circle' as const },
            { id: 'files', label: 'Files', icon: 'folder' as const },
            { id: 'git', label: 'Git', icon: 'git-branch' as const },
            { id: 'terminal', label: 'Terminal', icon: 'terminal' as const },
        ];
        const metrics = {
            tabMinWidth: 56,
            tabPaddingVertical: 6,
            tabPaddingHorizontal: 8,
            iconSize: 20,
            activePillRadius: 16,
            rowGap: 4,
            showLabels: true,
        };
        const onPress = () => {};

        let bump: React.Dispatch<React.SetStateAction<number>> | null = null;
        function Host() {
            const [, setTick] = React.useState(0);
            bump = setTick;
            return (
                <CockpitTabBarView
                    activeSurface="chat"
                    barTestId="cost-bar"
                    tabs={tabs}
                    tabTestIdPrefix="cost-tab-"
                    onSurfacePress={onPress}
                    layout="scroll"
                    bottomInset={34}
                    metrics={metrics}
                />
            );
        }

        const screen = await renderScreen(<Host />);
        const findScroller = () => screen.root.findAll((node) => typeof node.props?.onScroll === 'function' && node.props?.horizontal === true)[0]!;
        const firstOnScroll = findScroller().props.onScroll;
        const firstOnContentSizeChange = findScroller().props.onContentSizeChange;

        await act(async () => {
            bump?.((n) => n + 1);
        });

        expect(Object.is(findScroller().props.onScroll, firstOnScroll)).toBe(true);
        expect(Object.is(findScroller().props.onContentSizeChange, firstOnContentSizeChange)).toBe(true);
        await screen.unmount();
    });

    it('BotFaceRasterView.native & BotFaceLoopPlayer.native: memoize Skia Canvas renders and pass explicit worklet deps', async () => {
        const { BotFaceRasterView } = await import('@/components/sessions/bots/face/BotFaceRasterView.native');
        const { BotFaceLoopPlayer } = await import('@/components/sessions/bots/face/BotFaceLoopPlayer.native');

        const rasterImage = {
            width: 8,
            height: 8,
            data: new Uint8ClampedArray(8 * 8 * 4),
            smooth: false,
        };

        let tickSetter: React.Dispatch<React.SetStateAction<number>> | null = null;
        function RasterHost() {
            const [, setTick] = React.useState(0);
            tickSetter = setTick;
            return <BotFaceRasterView image={rasterImage} size={24} testID="bot-raster" />;
        }

        const rasterScreen = await renderScreen(<RasterHost />);
        expect(bridge.skiaCanvasRenders).toBe(1);
        for (let i = 0; i < 4; i += 1) {
            await act(async () => {
                tickSetter?.((n) => n + 1);
            });
        }
        expect(bridge.skiaCanvasRenders).toBe(1);
        await rasterScreen.unmount();

        // BotFaceLoopPlayer.native: explicit deps on useDerivedValue and memoized across parent updates.
        bridge.skiaCanvasRenders = 0;
        bridge.useDerivedValueDepsMissing = 0;
        const loop = {
            drawings: [{ yaw: 0, pitch: 0, roll: 0, mutter: null }],
            frames: [{ drawing: 0, holdMs: 400 }],
            periodMs: 400,
        };
        const rasterFn = () => ({ image: rasterImage, pad: 0 });
        const childrenFn = () => null;

        let loopTickSetter: React.Dispatch<React.SetStateAction<number>> | null = null;
        function LoopHost() {
            const [, setTick] = React.useState(0);
            loopTickSetter = setTick;
            return <BotFaceLoopPlayer loop={loop as any} seed={1} size={24} raster={rasterFn}>{childrenFn}</BotFaceLoopPlayer>;
        }

        const loopScreen = await renderScreen(<LoopHost />);
        expect(bridge.skiaCanvasRenders).toBe(1);
        expect(bridge.useDerivedValueDepsMissing).toBe(0);
        for (let i = 0; i < 4; i += 1) {
            await act(async () => {
                loopTickSetter?.((n) => n + 1);
            });
        }
        expect(bridge.skiaCanvasRenders).toBe(1);
        await loopScreen.unmount();
    });
});
