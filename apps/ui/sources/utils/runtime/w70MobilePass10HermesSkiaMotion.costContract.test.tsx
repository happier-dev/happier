import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { WALLPAPER_HAZE_LAYERS } from '@/components/atmosphere/wallpaperHazeModel';
import type { PictureRecord } from '@/components/atmosphere/pictureStore.types';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { Utf8TextDecoder } from './utf8TextDecoder';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stats = vi.hoisted(() => ({
    frameCallbacks: [] as Array<(info: unknown) => void>,
    frameSetActiveCalls: [] as boolean[],
    cancelAnimationCalls: [] as unknown[],
    skiaCanvasStyles: [] as unknown[],
    maskedViewProps: [] as Array<Record<string, unknown>>,
    reanimatedImageProps: [] as Array<Record<string, unknown>>,
    base64NativeEncodeCalls: 0,
    base64NativeDecodeCalls: 0,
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

vi.mock('expo-modules-core', async (original) => {
    const actual = await original<typeof import('expo-modules-core')>();
    return {
        ...actual,
        requireNativeModule: (name: string) => {
            if (name === 'HappierCryptoWorker') {
                return {
                    encodeContentValueBase64: async (b64: string) => b64,
                    decodeContentValueBase64: async (b64: string) => b64,
                };
            }
            if (name === 'HappierHostedWebFrame') {
                return {
                    registerArtifact: async () => ({ kind: 'registered' }),
                    unregisterArtifact: () => true,
                };
            }
            return actual.requireNativeModule(name);
        },
    };
});

vi.mock('@/encryption/base64', async (original) => {
    const actual = await original<typeof import('@/encryption/base64')>();
    return {
        ...actual,
        encodeBase64: (...args: Parameters<typeof actual.encodeBase64>) => {
            stats.base64NativeEncodeCalls += 1;
            return actual.encodeBase64(...args);
        },
        decodeBase64: (...args: Parameters<typeof actual.decodeBase64>) => {
            stats.base64NativeDecodeCalls += 1;
            return actual.decodeBase64(...args);
        },
    };
});

vi.mock('@react-native-masked-view/masked-view', () => ({
    default: (props: Record<string, unknown>) => {
        stats.maskedViewProps.push(props);
        return React.createElement('MaskedView', props, props.maskElement as React.ReactNode, props.children as React.ReactNode);
    },
}));

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock({ settleTimingCallbacks: false });
    return {
        ...base,
        default: {
            ...base.default,
            Image: (props: Record<string, unknown>) => {
                stats.reanimatedImageProps.push(props);
                return React.createElement('ReanimatedImage', props);
            },
        },
        useAnimatedStyle: (updater: () => Record<string, unknown>, deps?: unknown[]) =>
            // eslint-disable-next-line react-hooks/exhaustive-deps
            React.useMemo(() => base.useAnimatedStyle(updater), deps ?? [updater]),
        useFrameCallback: (callback: (info: unknown) => void) => {
            stats.frameCallbacks.push(callback);
            return {
                setActive: (active: boolean) => {
                    stats.frameSetActiveCalls.push(active);
                },
                isActive: false,
                callbackId: 1,
            };
        },
        cancelAnimation: (sv: unknown) => {
            stats.cancelAnimationCalls.push(sv);
            base.cancelAnimation();
        },
    };
});

vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    const base = createReactNativeSkiaMock();
    return {
        ...base,
        Canvas: (props: Record<string, unknown>) => {
            stats.skiaCanvasStyles.push(props.style);
            return React.createElement('SkiaCanvas', props, props.children as React.ReactNode);
        },
    };
});

vi.mock('@/components/atmosphere/renderBackdrop.native', () => ({
    NATIVE_TONE_SIDE: 16,
    acquireNativeBackdrop: () => ({ promise: new Promise<string>(() => {}), release() {} }),
    renderNativeWallpaperHaze: async () => ({ dispose() {} }),
    readNativePicturePixels: vi.fn(),
    renderNativeOrderedMask: async () => 'file:///tmp/ordered-mask.png',
}));

vi.mock('@/components/atmosphere/glyph/readGlyphLowPower.native', () => ({
    readGlyphLowPower: async () => false,
}));

vi.mock('@/components/atmosphere/glyph/glyphPainter.native', () => ({
    warmNativeGlyphAtlas: async () => ({}),
    createNativeGlyphPainter: () => ({
        reserveSpriteBatch: () => {},
        draw: () => {},
        paint: () => ({ dispose() {} }),
        dispose: () => {},
    }),
}));

vi.mock('@/components/atmosphere/useNativeMomentEnvironment', () => ({
    useNativeMomentEnvironment: () => ({ mark: {}, width: 200, height: 200, dpr: 2 }),
}));

vi.mock('@/components/auth/pairing/usePairingGlyphScene', () => ({
    usePairingGlyphScene: () => ({ layers: [], motion: null, sampled: { current: null } }),
}));

const { BotFaceMotion } = await import('@/components/sessions/bots/face/BotFaceMotion');
const { HomeOrbitBotMoon } = await import('@/components/atmosphere/orbit/HomeOrbitBotMoon');
const { AtmosphereDissolve } = await import('@/components/atmosphere/AtmosphereDissolve.native');
const { WallpaperHaze } = await import('@/components/atmosphere/WallpaperHaze.native');
const { GlyphSurface } = await import('@/components/atmosphere/glyph/GlyphSurface.native');
const { PairingQrMomentCanvas } = await import('@/components/auth/pairing/PairingQrMoment.native');
const { ContentMorphBackdrop } = await import('@/components/ui/motion/ContentMorphBackdrop');
const { ExternalSessionImportProgressBar } = await import('@/components/sessions/external/progress/ExternalSessionImportProgressBar');
const { encodeNativeContentValue } = await import('@/sync/encryption/nativeCryptoWorker/nativeCryptoWorker.native');
const { createExpoPluginNativeArtifactResourceRegistrar } = await import('@/sync/domains/plugins/availability/nativeArtifactResourceRegistrar.native');

describe('W70-MOBILE-NATIVE-P10 — Hermes, Skia, Reanimated & Native Motion Cost Contracts', () => {
    beforeEach(() => {
        stats.frameCallbacks.length = 0;
        stats.frameSetActiveCalls.length = 0;
        stats.cancelAnimationCalls.length = 0;
        stats.skiaCanvasStyles.length = 0;
        stats.maskedViewProps.length = 0;
        stats.reanimatedImageProps.length = 0;
        stats.base64NativeEncodeCalls = 0;
        stats.base64NativeDecodeCalls = 0;
    });

    afterEach(async () => {
        setReducedMotionPreferenceOverride(null);
        vi.restoreAllMocks();
        await standardCleanup();
    });

    it('C1: Utf8TextDecoder avoids per-decode Uint8Array wrapper and Uint16Array scratch allocations while preserving WHATWG parity', () => {
        const asciiJson = new TextEncoder().encode(JSON.stringify({
            sessions: Array.from({ length: 120 }, (_, i) => ({ id: `sess_${i}`, title: `Workspace item ${i}`, active: i % 2 === 0 })),
        }));
        const mixedUtf8 = new TextEncoder().encode('\uFEFFHello Zürich ✓ 😀 世界 — '.repeat(120));
        const nativeRef = new globalThis.TextDecoder();
        const decoder = new Utf8TextDecoder();

        // Warm any module-scope scratch buffer once before counting.
        expect(decoder.decode(asciiJson)).toBe(nativeRef.decode(asciiJson));
        expect(decoder.decode(mixedUtf8)).toBe(nativeRef.decode(mixedUtf8));

        const OriginalUint16Array = globalThis.Uint16Array;
        const OriginalUint8Array = globalThis.Uint8Array;
        let u16Allocs = 0;
        let u8Allocs = 0;
        globalThis.Uint16Array = new Proxy(OriginalUint16Array, {
            construct(target, args, newTarget) {
                u16Allocs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        globalThis.Uint8Array = new Proxy(OriginalUint8Array, {
            construct(target, args, newTarget) {
                u8Allocs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        try {
            for (let i = 0; i < 10; i += 1) {
                expect(decoder.decode(asciiJson)).toBe(nativeRef.decode(asciiJson));
                expect(decoder.decode(mixedUtf8)).toBe(nativeRef.decode(mixedUtf8));
                expect(decoder.decode(undefined)).toBe('');
            }
            expect(u16Allocs).toBe(0);
            expect(u8Allocs).toBe(0);
        } finally {
            globalThis.Uint16Array = OriginalUint16Array;
            globalThis.Uint8Array = OriginalUint8Array;
        }
    });

    it('C2: nativeCryptoWorker.native & nativeArtifactResourceRegistrar.native route base64 through canonical @/encryption/base64 (JSI on mobile)', async () => {
        const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
        const encoded = await encodeNativeContentValue(payload);
        expect(encoded).toEqual(payload);
        expect(stats.base64NativeEncodeCalls).toBe(1);
        expect(stats.base64NativeDecodeCalls).toBe(1);

        const registrar = createExpoPluginNativeArtifactResourceRegistrar();
        const res = await registrar.register({
            token: 'tok-1',
            storagePartitionId: 'part-1',
            storage: {
                kind: 'currentLoad',
                resources: [{
                    resourceId: 'index.html',
                    digest: `sha256:${'a'.repeat(64)}`,
                    byteSize: payload.byteLength,
                    bytes: payload,
                }],
            },
            policyTable: [] as never,
        });
        expect(res.kind).toBe('registered');
        expect(stats.base64NativeEncodeCalls).toBe(2);
    });

    it('C3: BotFaceMotion keeps useFrameCallback worklet identity stable across re-renders', async () => {
        const renderChild = () => null;
        const screen = await renderScreen(
            <BotFaceMotion mood="working" mode="reactions" visible size={24} turns="none" marker={<React.Fragment />}>
                {renderChild}
            </BotFaceMotion>,
        );
        for (const mood of ['done', 'working', 'needsYou', 'working'] as const) {
            await screen.update(
                <BotFaceMotion mood={mood} mode="reactions" visible size={24} turns="none" marker={<React.Fragment />}>
                    {renderChild}
                </BotFaceMotion>,
            );
        }
        const uniqueCallbacks = new Set(stats.frameCallbacks);
        expect(uniqueCallbacks.size).toBe(1);
        await screen.unmount();
    });

    it('C4: HomeOrbitBotMoon deactivates frame callback and cancels running animations on unmount while eligible', async () => {
        const moon = {
            key: 'bot-orbit-1',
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
        stats.frameSetActiveCalls.length = 0;
        stats.cancelAnimationCalls.length = 0;

        await screen.unmount();
        expect(stats.frameSetActiveCalls).toContain(false);
        expect(stats.cancelAnimationCalls.length).toBeGreaterThanOrEqual(2);
    });

    it('C5: AtmosphereDissolve.native keeps MaskedView maskElement and Reanimated.Image source/onLoad stable across child updates', async () => {
        const screen = await renderScreen(
            <AtmosphereDissolve visible leave="climb" height={240} reducedMotion={false}>
                <React.Fragment key="child-0" />
            </AtmosphereDissolve>,
        );
        const animatedView = screen.root.find((node) => typeof node.props?.onLayout === 'function');
        await React.act(async () => {
            animatedView.props.onLayout({ nativeEvent: { layout: { width: 390, height: 240 } } });
            await Promise.resolve();
            await Promise.resolve();
        });

        const maskElementBefore = stats.maskedViewProps[stats.maskedViewProps.length - 1]!.maskElement;
        const imagePropsBefore = stats.reanimatedImageProps[stats.reanimatedImageProps.length - 1]!;
        expect(imagePropsBefore).toBeDefined();

        for (let tick = 1; tick <= 4; tick += 1) {
            await screen.update(
                <AtmosphereDissolve visible leave="climb" height={240} reducedMotion={false}>
                    <React.Fragment key={`child-${tick}`} />
                </AtmosphereDissolve>,
            );
        }

        const maskElementAfter = stats.maskedViewProps[stats.maskedViewProps.length - 1]!.maskElement;
        const imagePropsAfter = stats.reanimatedImageProps[stats.reanimatedImageProps.length - 1]!;
        expect(Object.is(maskElementBefore, maskElementAfter)).toBe(true);
        expect(Object.is(imagePropsBefore.source, imagePropsAfter.source)).toBe(true);
        expect(Object.is(imagePropsBefore.onLoad, imagePropsAfter.onLoad)).toBe(true);
        await screen.unmount();
    });

    it('C6: WallpaperHaze.native avoids per-render Set allocations; GlyphSurface.native & PairingQrMoment.native stabilize Skia Canvas styles', async () => {
        const source: PictureRecord = { localId: 'cached', kind: 'builtin', data: 'cached', size: 1, createdAtMs: 1 };
        const size = { width: 390, height: 844 };
        const haze = { layers: WALLPAPER_HAZE_LAYERS, veil: null, ink: 'theme' as const };
        const job = { look: 'original' as const, theme: 'light' as const, page: [245, 245, 245] as [number, number, number] };

        const OriginalSet = globalThis.Set;
        let setAllocs = 0;
        globalThis.Set = new Proxy(OriginalSet, {
            construct(target, args, newTarget) {
                if (new Error().stack?.includes('WallpaperHaze.native')) {
                    setAllocs += 1;
                }
                return Reflect.construct(target, args, newTarget);
            },
        });
        let hazeScreen: Awaited<ReturnType<typeof renderScreen>> | null = null;
        try {
            hazeScreen = await renderScreen(
                <WallpaperHaze source={source} size={size} focus={{ x: 0.5, y: 0.5 }} haze={haze} job={job} />,
            );
            const afterMount = setAllocs;
            for (let i = 1; i <= 4; i += 1) {
                await hazeScreen.update(
                    <WallpaperHaze source={source} size={size} focus={{ x: 0.5 + i * 0.01, y: 0.5 }} haze={haze} job={job} />,
                );
            }
            expect(setAllocs - afterMount).toBe(0);
        } finally {
            globalThis.Set = OriginalSet;
            await hazeScreen?.unmount();
        }

        // GlyphSurface.native Canvas style identity across scene updates
        stats.skiaCanvasStyles.length = 0;
        const baseStyle = { opacity: 1 };
        const glyphScreen = await renderScreen(
            <GlyphSurface width={200} height={120} scene={[]} style={baseStyle} />,
        );
        const glyphStyleBefore = stats.skiaCanvasStyles[stats.skiaCanvasStyles.length - 1];
        for (let i = 1; i <= 3; i += 1) {
            await glyphScreen.update(
                <GlyphSurface width={200} height={120} scene={[]} style={baseStyle} testID={`glyph-${i}`} />,
            );
        }
        const glyphStyleAfter = stats.skiaCanvasStyles[stats.skiaCanvasStyles.length - 1];
        expect(Object.is(glyphStyleBefore, glyphStyleAfter)).toBe(true);
        await glyphScreen.unmount();

        // PairingQrMoment.native container View style stability across scene updates
        const qrScreen = await renderScreen(
            <PairingQrMomentCanvas size={180} scene={'still' as never} theme="dark" reducedMotion={false} pairing={false} machines={[]} />,
        );
        const qrViewBefore = qrScreen.root.find((n) => n.props?.pointerEvents === 'none' && n.props?.style?.width === 180).props.style;
        await qrScreen.update(
            <PairingQrMomentCanvas size={180} scene={'active' as never} theme="light" reducedMotion={false} pairing={false} machines={[]} />,
        );
        const qrViewAfter = qrScreen.root.find((n) => n.props?.pointerEvents === 'none' && n.props?.style?.width === 180).props.style;
        expect(Object.is(qrViewBefore, qrViewAfter)).toBe(true);
        await qrScreen.unmount();
    });

    it('C7: ContentMorphBackdrop & ExternalSessionImportProgressBar allocate Animated.Value lazily, memoize interpolation, and stop animations on unmount', async () => {
        const { Animated } = await import('react-native');
        const OriginalValue = Animated.Value;
        let valueAllocs = 0;
        const stopSpy = vi.fn();
        const parallelSpy = vi.spyOn(Animated, 'parallel').mockReturnValue({
            start: vi.fn(),
            stop: stopSpy,
            reset: vi.fn(),
        });
        Animated.Value = new Proxy(OriginalValue, {
            construct(target, args, newTarget) {
                valueAllocs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        try {
            const morphScreen = await renderScreen(
                <ContentMorphBackdrop backdrop={<React.Fragment />}>
                    <React.Fragment key="a" />
                </ContentMorphBackdrop>,
            );
            const layoutNode = morphScreen.root.find((n) => typeof n.props?.onLayout === 'function');
            await React.act(async () => {
                layoutNode.props.onLayout({ nativeEvent: { layout: { width: 120, height: 40 } } });
            });
            await React.act(async () => {
                layoutNode.props.onLayout({ nativeEvent: { layout: { width: 180, height: 48 } } });
            });
            for (let i = 0; i < 4; i += 1) {
                await morphScreen.update(
                    <ContentMorphBackdrop backdrop={<React.Fragment />}>
                        <React.Fragment key={`tick-${i}`} />
                    </ContentMorphBackdrop>,
                );
            }
            expect(valueAllocs).toBe(2);
            await morphScreen.unmount();
            expect(stopSpy).toHaveBeenCalledTimes(1);

            // ExternalSessionImportProgressBar: lazy Animated.Value + memoized interpolate
            valueAllocs = 0;
            const interpolateSpy = vi.spyOn(OriginalValue.prototype, 'interpolate');
            const progressScreen = await renderScreen(
                <ExternalSessionImportProgressBar importedItemCount={1} totalItemEstimate={10} ratio={0.1} accessibilityLabel="Import" />,
            );
            for (let i = 2; i <= 5; i += 1) {
                await progressScreen.update(
                    <ExternalSessionImportProgressBar importedItemCount={i} totalItemEstimate={10} ratio={i / 10} accessibilityLabel="Import" />,
                );
            }
            expect(valueAllocs).toBe(1);
            expect(interpolateSpy).toHaveBeenCalledTimes(1);
            await progressScreen.unmount();
        } finally {
            Animated.Value = OriginalValue;
            parallelSpy.mockRestore();
        }
    });
});
