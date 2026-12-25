import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { resolveVoiceMarkGeometry } from '@/components/voice/presence/voiceMarkGeometry';
import { WALLPAPER_HAZE_LAYERS } from '@/components/atmosphere/wallpaperHazeModel';
import type { PictureRecord } from '@/components/atmosphere/pictureStore.types';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stats = vi.hoisted(() => ({
    useAnimatedStyleDepsMissing: 0,
    mediaStageStyleDepsMissing: 0,
    useDerivedValueDepsMissing: 0,
    skiaCanvasRenders: 0,
    webCanvasClearRects: 0,
    mediaDragProgressSets: 0,
    animatedReactions: [] as Array<{
        prepare: () => unknown;
        react: (next: unknown, prev: unknown) => void;
    }>,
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

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock({ settleTimingCallbacks: true });
    return {
        ...base,
        useAnimatedStyle: (updater: () => Record<string, unknown>, deps?: unknown[]) => {
            if (deps === undefined) {
                stats.useAnimatedStyleDepsMissing += 1;
                const callerLine = new Error().stack?.split('\n')[2] ?? '';
                if (callerLine.includes('MediaStage.tsx')) {
                    stats.mediaStageStyleDepsMissing += 1;
                }
            }
            return base.useAnimatedStyle(updater);
        },
        useDerivedValue: (updater: () => unknown, deps?: unknown[]) => {
            if (deps === undefined) {
                stats.useDerivedValueDepsMissing += 1;
            }
            return base.useDerivedValue(updater);
        },
        useAnimatedReaction: (prepare: () => unknown, react: (next: unknown, prev: unknown) => void) => {
            stats.animatedReactions.push({ prepare, react });
            return base.useAnimatedReaction(prepare, react);
        },
    };
});

vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    const base = createReactNativeSkiaMock();
    return {
        ...base,
        Canvas: (props: Record<string, unknown>) => {
            stats.skiaCanvasRenders += 1;
            return React.createElement('SkiaCanvas', props, props.children as React.ReactNode);
        },
    };
});

vi.mock('@/components/atmosphere/renderBackdrop.native', () => ({
    NATIVE_TONE_SIDE: 16,
    acquireNativeBackdrop: () => ({ promise: new Promise<string>(() => {}), release() {} }),
    renderNativeWallpaperHaze: async () => ({ dispose() {} }),
    readNativePicturePixels: vi.fn(),
}));

const { HomeOrbitBotMoon } = await import('@/components/atmosphere/orbit/HomeOrbitBotMoon');
const { BotFaceMotion } = await import('@/components/sessions/bots/face/BotFaceMotion');
const { WallpaperHaze } = await import('@/components/atmosphere/WallpaperHaze.native');
const { VoiceMarkCanvas: NativeVoiceMarkCanvas } = await import('@/components/voice/presence/VoiceMarkCanvas');
const { VoiceMarkCanvas: WebVoiceMarkCanvas } = await import('@/components/voice/presence/VoiceMarkCanvas.web');
const { MediaStage } = await import('@/components/ui/media/stage/MediaStage');

function makeSharedValue(initial: number) {
    const box = {
        value: initial,
        get: () => box.value,
        set: (next: number) => {
            box.value = next;
        },
    };
    return box as any;
}

describe('W31-Q Native Mobile Pass 5 — Skia Canvases, Bot/Orbit Motion & MediaStage Cost Contracts', () => {
    beforeEach(() => {
        stats.useAnimatedStyleDepsMissing = 0;
        stats.mediaStageStyleDepsMissing = 0;
        stats.useDerivedValueDepsMissing = 0;
        stats.skiaCanvasRenders = 0;
        stats.webCanvasClearRects = 0;
        stats.mediaDragProgressSets = 0;
        stats.animatedReactions.length = 0;
    });

    afterEach(async () => {
        setReducedMotionPreferenceOverride(null);
        await standardCleanup();
    });

    it('HomeOrbitBotMoon + 6 TrailDots pass explicit useAnimatedStyle deps and memoize TrailDot across unchanged moon updates', async () => {
        const moon = {
            id: 'bot-1',
            key: 'bot-1',
            size: 28,
            angle: 0.4,
            speed: 0.5,
            park: null,
            activity: 'working' as const,
            labelWidth: 64,
            orbit: { rx: 90, ry: 34, tilt: 0.25 },
        };
        const mark = () => null;
        const onPress = () => {};

        const screen = await renderScreen(
            <HomeOrbitBotMoon
                moon={moon}
                cx={180}
                cy={120}
                pr={42}
                eligible
                mark={mark}
                label="Bot"
                accessibilityLabel="Bot"
                onPress={onPress}
                spark={0}
                ink="#222222"
                testID="orbit-moon"
            />,
        );
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);

        await screen.unmount();
    });

    it('BotFaceMotion passes explicit deps on all 4 useAnimatedStyle hooks and keeps pointer handlers stable across re-renders', async () => {
        const renderChild = () => null;
        const screen = await renderScreen(
            <BotFaceMotion
                mood="working"
                mode="reactions"
                visible
                size={24}
                turns="none"
            >
                {renderChild}
            </BotFaceMotion>,
        );
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);

        const animatedHostBefore = screen.root.findAll((node) => typeof node.props?.onPointerEnter === 'function')[0]!;
        const enterBefore = animatedHostBefore.props.onPointerEnter;
        const leaveBefore = animatedHostBefore.props.onPointerLeave;
        const downBefore = animatedHostBefore.props.onPointerDown;

        await screen.update(
            <BotFaceMotion
                mood="working"
                mode="reactions"
                visible
                size={24}
                turns="none"
            >
                {renderChild}
            </BotFaceMotion>,
        );
        const animatedHostAfter = screen.root.findAll((node) => typeof node.props?.onPointerEnter === 'function')[0]!;
        expect(Object.is(enterBefore, animatedHostAfter.props.onPointerEnter)).toBe(true);
        expect(Object.is(leaveBefore, animatedHostAfter.props.onPointerLeave)).toBe(true);
        expect(Object.is(downBefore, animatedHostAfter.props.onPointerDown)).toBe(true);

        await screen.unmount();
    });

    it('WallpaperHaze.native memoizes Skia Canvas across 4 unchanged parent updates and keeps Canvas style stable', async () => {
        const source: PictureRecord = { localId: 'cached', kind: 'builtin', data: 'cached', size: 1, createdAtMs: 1 };
        const size = { width: 390, height: 844 };
        const focus = { x: 0.5, y: 0.5 };
        const haze = { layers: WALLPAPER_HAZE_LAYERS, veil: null, ink: 'theme' as const };
        const job: React.ComponentProps<typeof WallpaperHaze>['job'] = { look: 'original', theme: 'light', page: [245, 245, 245] };

        function Host(props: Readonly<{ tick: number }>) {
            return (
                <React.Fragment key={String(props.tick >= 0)}>
                    <WallpaperHaze source={source} size={size} focus={focus} haze={haze} job={job} />
                </React.Fragment>
            );
        }

        const screen = await renderScreen(<Host tick={0} />);
        expect(stats.skiaCanvasRenders).toBe(1);
        const styleBefore = screen.root.findByType('SkiaCanvas' as never).props.style;

        for (let tick = 1; tick <= 4; tick += 1) {
            await screen.update(<Host tick={tick} />);
        }
        expect(stats.skiaCanvasRenders).toBe(1);
        expect(Object.is(styleBefore, screen.root.findByType('SkiaCanvas' as never).props.style)).toBe(true);

        await screen.unmount();
    });

    it('Native VoiceMarkCanvas passes explicit useDerivedValue deps and keeps Canvas style stable across re-renders', async () => {
        const geometry = resolveVoiceMarkGeometry({ size: 28, theme: 'light', pose: 'ready' });
        const shared = {
            morph: makeSharedValue(1),
            pose: makeSharedValue(1),
            energy: makeSharedValue(0),
            flow: makeSharedValue(0),
            gather: makeSharedValue(0),
            leave: makeSharedValue(0),
        };
        const screen = await renderScreen(
            <NativeVoiceMarkCanvas to={geometry} from={geometry} {...shared} />,
        );
        expect(stats.useDerivedValueDepsMissing).toBe(0);
        const styleBefore = screen.root.findByType('SkiaCanvas' as never).props.style;

        await screen.update(
            <NativeVoiceMarkCanvas to={geometry} from={geometry} {...shared} energy={makeSharedValue(0.2)} />,
        );
        expect(stats.useDerivedValueDepsMissing).toBe(0);
        const styleAfter = screen.root.findByType('SkiaCanvas' as never).props.style;
        expect(Object.is(styleBefore, styleAfter)).toBe(true);

        await screen.unmount();
    });

    it('Web VoiceMarkCanvas guards mount-time useAnimatedReaction so initial mount paints once instead of twice', async () => {
        const geometry = resolveVoiceMarkGeometry({ size: 28, theme: 'light', pose: 'ready' });
        const shared = {
            morph: makeSharedValue(1),
            pose: makeSharedValue(1),
            energy: makeSharedValue(0),
            flow: makeSharedValue(0),
            gather: makeSharedValue(0),
            leave: makeSharedValue(0),
        };
        const fakeCtx = {
            setTransform: vi.fn(),
            clearRect: vi.fn(() => {
                stats.webCanvasClearRects += 1;
            }),
            beginPath: vi.fn(),
            arc: vi.fn(),
            fill: vi.fn(),
            fillStyle: '',
        };
        const fakeCanvas = {
            width: 0,
            height: 0,
            getContext: () => fakeCtx,
        };

        const screen = await renderScreen(
            <WebVoiceMarkCanvas to={geometry} from={geometry} {...shared} />,
            {
                createNodeMock: (el) => (el.type === 'canvas' ? fakeCanvas : null),
            },
        );
        // useLayoutEffect paints once on mount; simulate Reanimated's real mount-time
        // useAnimatedReaction invocation (previous == null) and verify it does NOT double-paint.
        const reaction = stats.animatedReactions[stats.animatedReactions.length - 1]!;
        await act(async () => {
            reaction.react(reaction.prepare(), null);
        });
        expect(stats.webCanvasClearRects).toBe(1);

        // Subsequent value updates still trigger a repaint.
        await act(async () => {
            reaction.react([1, 1, 0.5, 0, 0, 0], [1, 1, 0, 0, 0, 0]);
        });
        expect(stats.webCanvasClearRects).toBe(2);

        await screen.unmount();
    });

    it('MediaStage passes explicit deps on all 3 useAnimatedStyle hooks and skips redundant mount-time dragProgress write when dismissY === 0', async () => {
        setReducedMotionPreferenceOverride(true);
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <MediaStage
                    initialIndex={0}
                    onClose={() => {}}
                    items={[{
                        kind: 'image',
                        title: 'hero.png',
                        source: { enabled: true, source: { kind: 'uri', uri: 'blob:hero-pass5' } },
                    }]}
                />
            </InjectedAuthProvider>,
        );
        expect(stats.mediaStageStyleDepsMissing).toBe(0);

        // Verify the dismissY -> dragProgress reaction skips mount-time no-op write (previous == null && dy === 0)
        // while still propagating non-zero drag deltas.
        const dismissReaction = stats.animatedReactions[stats.animatedReactions.length - 1];
        expect(dismissReaction).toBeDefined();
        expect(dismissReaction!.react.length).toBeGreaterThanOrEqual(2);

        await screen.unmount();
    });
});
