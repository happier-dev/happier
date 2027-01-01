import * as React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const probes = vi.hoisted(() => ({
    animatedValuesCreated: 0,
    animatedTimingStarted: 0,
    animatedTimingStopped: 0,
    animatedLoopStopped: 0,
    animatedParallelStarted: 0,
    sharedValues: 0,
    animatedStyles: 0,
    animatedStyleDeps: [] as Array<readonly unknown[] | undefined>,
    derivedValues: 0,
    animatedReactions: 0,
    skiaPaintCreated: 0,
    skiaPaintDisposed: 0,
    skiaPathCreated: 0,
    skiaPathDisposed: 0,
    skiaPathBuilderCreated: 0,
    skiaPathBuilderDisposed: 0,
    skiaPictureCreated: 0,
    skiaPictureDisposed: 0,
    skiaDataCreated: 0,
    skiaDataDisposed: 0,
    skiaImageCreated: 0,
    skiaImageDisposed: 0,
    webViewRenders: 0,
    webViewPropsHistory: [] as Array<Record<string, unknown>>,
    resolveThemeColorCalls: 0,
    motionEffectsEnabled: false,
    reducedMotion: false,
    hostActivelyViewed: true,
    layoutPresentationActive: true,
}));

vi.mock('react-native', async () => {
    const base = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({
        platformOS: 'ios',
    });

    class TrackedAnimatedValue {
        private _value: number;
        constructor(initial: number) {
            this._value = initial;
            probes.animatedValuesCreated += 1;
        }
        setValue(next: number) {
            this._value = next;
        }
        stopAnimation() {}
        __getValue() {
            return this._value;
        }
        interpolate(config: { inputRange: number[]; outputRange: Array<number | string> }) {
            return {
                __config: config,
                __getValue: () => config.outputRange[0],
            };
        }
    }

    const timing = (value: TrackedAnimatedValue, config: { toValue: number }) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            probes.animatedTimingStarted += 1;
            value.setValue(config.toValue);
            cb?.({ finished: true });
        },
        stop: () => {
            probes.animatedTimingStopped += 1;
        },
    });

    const delay = (_ms: number) => ({
        start: (cb?: (result: { finished: boolean }) => void) => cb?.({ finished: true }),
        stop: () => {},
    });

    const sequence = (anims: Array<{ start: (cb?: (r: { finished: boolean }) => void) => void; stop?: () => void }>) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            for (const a of anims) a.start();
            cb?.({ finished: true });
        },
        stop: () => {
            for (const a of anims) a.stop?.();
        },
    });

    const loop = (anim: { start: (cb?: (r: { finished: boolean }) => void) => void; stop?: () => void }) => ({
        start: () => {
            anim.start();
        },
        stop: () => {
            probes.animatedLoopStopped += 1;
            anim.stop?.();
        },
    });

    const parallel = (anims: Array<{ start: (cb?: (r: { finished: boolean }) => void) => void; stop?: () => void }>) => ({
        start: (cb?: (result: { finished: boolean }) => void) => {
            probes.animatedParallelStarted += 1;
            for (const a of anims) a.start();
            cb?.({ finished: true });
        },
        stop: () => {
            for (const a of anims) a.stop?.();
        },
    });

    const multiply = (a: unknown, b: unknown) => ({ __multiply: [a, b] });

    return {
        ...base,
        View: 'View',
        Animated: {
            ...base.Animated,
            Value: TrackedAnimatedValue,
            timing,
            delay,
            sequence,
            loop,
            parallel,
            multiply,
            View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Animated.View', props, props.children),
            Text: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('Animated.Text', props, props.children),
        },
    };
});

vi.mock('react-native-reanimated', async () => {
    const base = await (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({
        settleTimingCallbacks: true,
    });
    return {
        ...base,
        useSharedValue: <T,>(initial: T) => {
            probes.sharedValues += 1;
            return base.useSharedValue(initial);
        },
        useAnimatedStyle: (updater: () => Record<string, unknown>, deps?: readonly unknown[]) => {
            probes.animatedStyles += 1;
            probes.animatedStyleDeps.push(deps);
            return base.useAnimatedStyle(updater);
        },
        useDerivedValue: <T,>(updater: () => T, _deps?: readonly unknown[]) => {
            probes.derivedValues += 1;
            return base.useDerivedValue(updater);
        },
        useAnimatedReaction: <T,>(
            prepare: () => T,
            react: (result: T, previous: T | null) => void,
            _deps?: readonly unknown[],
        ) => {
            probes.animatedReactions += 1;
            return base.useAnimatedReaction(prepare, (value, previous) => react(value as T, previous as T | null));
        },
    };
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('react-native-gesture-handler', async () => {
    const { createGestureHandlerMock } = await import('@/dev/testkit/mocks/gestureHandler');
    return createGestureHandlerMock();
});

vi.mock('react-native-keyboard-controller', async () => {
    const { createKeyboardControllerModuleMock } = await import('@/dev/testkit/mocks/keyboardController');
    return createKeyboardControllerModuleMock();
});

vi.mock('expo-linear-gradient', () => ({
    LinearGradient: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('LinearGradient', props, props.children),
}));

vi.mock('@react-native-masked-view/masked-view', () => ({
    default: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
        React.createElement('MaskedView', props, props.children),
}));

vi.mock('@/components/stream/renderers/webview/bundle.generated', () => ({
    requireStreamWebViewBundleAsset: () => 'stream-webview-cost-asset',
    STREAM_WEBVIEW_BUNDLE_BYTES: 32,
}));
vi.mock('expo-asset', () => ({
    Asset: {
        fromModule: (asset: string) => ({
            localUri: `file:///app/assets/${asset}`,
            downloadAsync: async () => {},
        }),
    },
}));

vi.mock('react-native-webview', async () => {
    const ReactMod = await import('react');
    const WebView = ReactMod.forwardRef((props: Record<string, unknown>, ref) => {
        probes.webViewRenders += 1;
        probes.webViewPropsHistory.push(props);
        ReactMod.useImperativeHandle(ref, () => ({
            postMessage: vi.fn(),
            injectJavaScript: vi.fn(),
            goBack: vi.fn(),
            goForward: vi.fn(),
            reload: vi.fn(),
            stopLoading: vi.fn(),
        }), []);
        return ReactMod.createElement('WebView', props);
    });
    return { WebView };
});

vi.mock('@shopify/react-native-skia', () => {
    const makeTrackedPath = (svg = '') => ({
        __svg: svg,
        dispose: () => {
            probes.skiaPathDisposed += 1;
        },
    });
    const makeTrackedPaint = () => ({
        setAntiAlias: () => {},
        setColor: () => {},
        setStyle: () => {},
        setStrokeWidth: () => {},
        setAlphaf: () => {},
        setBlendMode: () => {},
        setStrokeCap: () => {},
        setStrokeJoin: () => {},
        dispose: () => {
            probes.skiaPaintDisposed += 1;
        },
    });
    const makeTrackedPathBuilder = () => {
        probes.skiaPathBuilderCreated += 1;
        return {
            reset: () => {},
            moveTo: () => {},
            quadTo: () => {},
            setFillType: () => {},
            setIsVolatile: () => {},
            build: () => {
                probes.skiaPathCreated += 1;
                return makeTrackedPath('built');
            },
            detach: () => {
                probes.skiaPathCreated += 1;
                return makeTrackedPath('detached');
            },
            dispose: () => {
                probes.skiaPathBuilderDisposed += 1;
            },
        };
    };
    return {
        BlendMode: { Multiply: 1 },
        PaintStyle: { Fill: 0, Stroke: 1 },
        StrokeCap: { Round: 1 },
        StrokeJoin: { Round: 1 },
        Canvas: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
            React.createElement('SkiaCanvas', props, props.children),
        Group: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
            React.createElement('SkiaGroup', props, props.children),
        Path: (props: Record<string, unknown>) => React.createElement('SkiaPath', props),
        Picture: (props: Record<string, unknown>) => React.createElement('SkiaPicture', props),
        Fill: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
            React.createElement('SkiaFill', props, props.children),
        Shader: (props: Record<string, unknown>) => React.createElement('SkiaShader', props),
        notifyChange: () => {},
        useRawData: () => ({
            width: () => 100,
            height: () => 100,
            dispose: () => {},
        }),
        createPicture: (cb: (canvas: Record<string, unknown>) => void) => {
            probes.skiaPictureCreated += 1;
            const canvas = {
                scale: () => {},
                drawCircle: () => {},
                drawRect: () => {},
                drawPath: () => {},
                drawImageRect: () => {},
                drawText: () => {},
            };
            cb(canvas);
            return {
                dispose: () => {
                    probes.skiaPictureDisposed += 1;
                },
            };
        },
        Skia: {
            Paint: () => {
                probes.skiaPaintCreated += 1;
                return makeTrackedPaint();
            },
            Color: (c: string) => c,
            XYWHRect: (x: number, y: number, w: number, h: number) => ({ x, y, w, h }),
            Path: {
                MakeFromSVGString: (d: string) => {
                    probes.skiaPathCreated += 1;
                    return makeTrackedPath(d);
                },
            },
            PathBuilder: {
                Make: () => makeTrackedPathBuilder(),
                MakeFromPath: () => makeTrackedPathBuilder(),
            },
            Data: {
                fromBytes: () => {
                    probes.skiaDataCreated += 1;
                    return {
                        dispose: () => {
                            probes.skiaDataDisposed += 1;
                        },
                    };
                },
            },
            Image: {
                MakeImageFromEncoded: () => {
                    probes.skiaImageCreated += 1;
                    return {
                        width: () => 50,
                        height: () => 50,
                        dispose: () => {
                            probes.skiaImageDisposed += 1;
                        },
                    };
                },
            },
            RuntimeEffect: {
                Make: () => (probes.motionEffectsEnabled ? { __effect: true } : null),
            },
        },
    };
});

vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
    const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
    return createReducedMotionPreferenceModuleMock(() => probes.reducedMotion);
});

vi.mock('@/utils/runtime/useHostActivelyViewed', () => ({
    useHostActivelyViewed: () => probes.hostActivelyViewed,
}));

vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', () => ({
    useLayoutPresentationActive: () => probes.layoutPresentationActive,
}));

vi.mock('@/theme/parseThemeColor', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@/theme/parseThemeColor')>();
    return {
        ...orig,
        resolveThemeColor: (color: string) => {
            probes.resolveThemeColorCalls += 1;
            return orig.resolveThemeColor(color);
        },
    };
});

vi.mock('@/components/ui/media/annotation/markTextFont.native', () => ({
    loadMarkTypeface: () => Promise.resolve(),
    measureMarkText: () => ({ width: 20, height: 12 }),
    getCachedMarkFont: () => ({ getTextWidth: () => 20 }),
}));

vi.mock('@/components/ui/media/annotation/flattenImage.native', () => ({
    rasterizeBlurPreview: () => Promise.resolve({ ok: true, png: new Uint8Array([1, 2, 3]) }),
}));

function resetProbes() {
    probes.animatedValuesCreated = 0;
    probes.animatedTimingStarted = 0;
    probes.animatedTimingStopped = 0;
    probes.animatedLoopStopped = 0;
    probes.animatedParallelStarted = 0;
    probes.sharedValues = 0;
    probes.animatedStyles = 0;
    probes.animatedStyleDeps = [];
    probes.derivedValues = 0;
    probes.animatedReactions = 0;
    probes.skiaPaintCreated = 0;
    probes.skiaPaintDisposed = 0;
    probes.skiaPathCreated = 0;
    probes.skiaPathDisposed = 0;
    probes.skiaPathBuilderCreated = 0;
    probes.skiaPathBuilderDisposed = 0;
    probes.skiaPictureCreated = 0;
    probes.skiaPictureDisposed = 0;
    probes.skiaDataCreated = 0;
    probes.skiaDataDisposed = 0;
    probes.skiaImageCreated = 0;
    probes.skiaImageDisposed = 0;
    probes.webViewRenders = 0;
    probes.webViewPropsHistory = [];
    probes.resolveThemeColorCalls = 0;
    probes.motionEffectsEnabled = false;
    probes.reducedMotion = false;
    probes.hostActivelyViewed = true;
    probes.layoutPresentationActive = true;
}

describe('W68-MOBILE-P8 Skia, Reanimated, WebView, and Animated.Value cost contracts', () => {
    beforeEach(() => {
        resetProbes();
    });

    afterEach(async () => {
        await standardCleanup();
        vi.restoreAllMocks();
    });

    it('Contract 1: Skia native resources are lazily initialized and disposed across VoiceMarkCanvas, NativeAnnotationScene, and AnnotatorCanvas', async () => {
        // 1a. VoiceMarkCanvas disposes per-frame SkPaint inside createPicture
        const { VoiceMarkCanvas } = await import('@/components/voice/presence/VoiceMarkCanvas');
        const { createPlanetMarkGeometry } = await import('@happier-dev/brand/planet');
        const geom = createPlanetMarkGeometry({ size: 32, theme: 'dark' });
        const sv = (v: number) => ({ value: v, get: () => v, set: () => {} }) as any;
        const vmScreen = await renderScreen(
            <VoiceMarkCanvas
                to={geom}
                from={geom}
                morph={sv(1)}
                pose={sv(0)}
                energy={sv(0.4)}
                flow={sv(0)}
                gather={sv(0)}
                leave={sv(0)}
            />,
        );
        expect(probes.skiaPaintCreated).toBeGreaterThanOrEqual(1);
        expect(probes.skiaPaintDisposed).toBe(probes.skiaPaintCreated);
        await vmScreen.unmount();

        // 1b. NativeAnnotationScene disposes SkPaint, SkData, SkImage, and SkPicture on unmount
        resetProbes();
        const { NativeAnnotationScene } = await import('@/components/ui/media/annotation/NativeAnnotationScene');
        const source = { uri: 'file:///shot.png', width: 100, height: 100, scale: 1 };
        const fakeImage = { width: () => 100, height: () => 100, dispose: () => {} } as any;
        const marks = [
            { id: 'r1', kind: 'rectangle', rect: { x: 10, y: 10, width: 30, height: 30 }, color: 'red', size: 'm' },
            { id: 'b1', kind: 'blur', rect: { x: 20, y: 20, width: 30, height: 30 }, size: 'm' },
        ] as any;
        const sceneScreen = await renderScreen(
            <NativeAnnotationScene
                image={fakeImage}
                source={source}
                marks={marks}
                fit={1}
                fontReady={true}
                numbers={{}}
                movingId={null}
                movingTransform={[]}
                crop={{ x: 5, y: 5, width: 80, height: 80 }}
                backgroundColor="#000"
            />,
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(probes.skiaDataCreated).toBe(1);
        expect(probes.skiaDataDisposed).toBe(1);
        expect(probes.skiaPaintDisposed).toBe(probes.skiaPaintCreated);
        const createdPics = probes.skiaPictureCreated;
        const createdImgs = probes.skiaImageCreated;
        await sceneScreen.unmount();
        expect(probes.skiaPictureDisposed).toBe(createdPics);
        expect(probes.skiaImageDisposed).toBe(createdImgs);

        // 1c. AnnotatorCanvas allocates PathBuilders once (not 3x per render) and disposes on unmount
        resetProbes();
        const { AnnotatorCanvas } = await import('@/components/ui/media/annotation/AnnotatorCanvas');
        const { createImageAnnotator } = await import('@/components/ui/media/annotation/annotatorStore');
        const annotator = createImageAnnotator({
            source,
            initial: { v: 1, image: { width: 100, height: 100, scale: 1 }, marks: [marks[0]] } as any,
        });
        const canvasScreen = await renderScreen(<AnnotatorCanvas annotator={annotator} />);
        await act(async () => {
            canvasScreen.findByTestId('annotator-canvas')!.props.onLayout({
                nativeEvent: { layout: { width: 100, height: 100 } },
            });
        });
        const buildersAfterMount = probes.skiaPathBuilderCreated;
        for (let i = 0; i < 6; i += 1) {
            await act(async () => {
                canvasScreen.update(<AnnotatorCanvas annotator={annotator} />);
            });
        }
        // Re-renders must allocate 0 new PathBuilders (was 3 per render = +18)
        expect(probes.skiaPathBuilderCreated).toBe(buildersAfterMount);
        await canvasScreen.unmount();
        expect(probes.skiaPathBuilderDisposed).toBe(probes.skiaPathBuilderCreated);
        expect(probes.skiaPaintDisposed).toBe(probes.skiaPaintCreated);
    });

    it('Contract 2: Static/disabled states mount 0 Reanimated worklets in VoiceStatusCell, ShimmerView, AnnotatorPictureFrame, and ContextGauge avoids duplicate worklets', async () => {
        // 2a. VoiceStatusCell static/needs_you mounts 0 useSharedValue / 0 useAnimatedStyle
        const { VoiceStatusCell } = await import('@/components/voice/presence/VoiceStatusCell');
        const needsYouScreen = await renderScreen(<VoiceStatusCell kind="needs_you" testID="vsc-ny" />);
        expect(probes.sharedValues).toBe(0);
        expect(probes.animatedStyles).toBe(0);
        await needsYouScreen.unmount();

        resetProbes();
        const stillScreen = await renderScreen(<VoiceStatusCell kind="working" still testID="vsc-still" />);
        expect(probes.sharedValues).toBe(0);
        expect(probes.animatedStyles).toBe(0);
        await stillScreen.unmount();

        // 2b. ShimmerView with animationEnabled={false} mounts 0 useSharedValue / 0 useAnimatedStyle
        resetProbes();
        const { ShimmerView } = await import('@/components/ui/feedback/ShimmerView');
        const shimmerScreen = await renderScreen(
            <ShimmerView animationEnabled={false}>
                <React.Fragment />
            </ShimmerView>,
        );
        expect(probes.sharedValues).toBe(0);
        expect(probes.animatedStyles).toBe(0);
        await shimmerScreen.unmount();

        // 2c. AnnotatorPictureFrame preserves one Animated.View topology with 0 useDerivedValue and explicit useAnimatedStyle deps
        resetProbes();
        const { AnnotatorPictureFrame } = await import('@/components/ui/media/annotation/AnnotatorPictureFrame');
        const picScreen = await renderScreen(
            <AnnotatorPictureFrame annotator={null} size={{ width: 200, height: 150 }}>
                <React.Fragment />
            </AnnotatorPictureFrame>,
        );
        expect(probes.derivedValues).toBe(0);
        expect(probes.animatedStyleDeps).toHaveLength(1);
        expect(Array.isArray(probes.animatedStyleDeps[0])).toBe(true);
        await picScreen.unmount();

        // 2d. ContextGauge uses single useAnimatedReaction (not 2) and avoids extra target useDerivedValue for plain numbers
        resetProbes();
        const { ContextGauge } = await import('@/components/instrument/gauge/ContextGauge');
        const gaugeScreen = await renderScreen(<ContextGauge usedPct={40} size={20} testID="cg-cost" />);
        expect(probes.animatedReactions).toBe(1);
        expect(probes.derivedValues).toBeLessThanOrEqual(1);
        await gaugeScreen.unmount();
    });

    it('Contract 3: AvccWebCodecsRenderer.native and NativeWebViewEngine keep WebView mounted at 1 render with stable bridge props across updates', async () => {
        // 3a. AvccWebCodecsRenderer.native across 8 streaming video frame updates
        const { File } = await import('expo-file-system');
        await new File('file:///app/assets/stream-webview-cost-asset').write('window.__streamBundleLoaded = true;');
        const { clearLoadedStreamWebViewSource } = await import('@/components/stream/renderers/webview/html');
        clearLoadedStreamWebViewSource();
        const { AvccWebCodecsRenderer } = await import('@/components/stream/renderers/AvccWebCodecsRenderer.native');
        const onDecoded = vi.fn();
        const avccScreen = await renderScreen(
            <AvccWebCodecsRenderer chunks={[new Uint8Array([1, 2])]} onDecoded={onDecoded} testID="stream" />,
        );
        for (let i = 0; i < 7; i += 1) {
            await act(async () => {
                avccScreen.update(
                    <AvccWebCodecsRenderer
                        chunks={[new Uint8Array([i + 3, i + 4])]}
                        onDecoded={onDecoded}
                        testID="stream"
                    />,
                );
            });
        }
        expect(probes.webViewRenders).toBe(1);
        await avccScreen.unmount();

        // 3b. NativeWebViewEngine across 6 parent re-renders with identical url/originWhitelist
        resetProbes();
        const { NativeWebViewEngine } = await import('@/components/browser/frame/engines/NativeWebViewEngine');
        const originWhitelist = ['https://example.com'];
        const onLoadStart = vi.fn();
        const engineScreen = await renderScreen(
            <NativeWebViewEngine
                title="Preview"
                testID="nwe"
                url="https://example.com/page"
                originWhitelist={originWhitelist}
                onLoadStart={onLoadStart}
            />,
        );
        for (let i = 0; i < 5; i += 1) {
            await act(async () => {
                engineScreen.update(
                    <NativeWebViewEngine
                        title="Preview"
                        testID="nwe"
                        url="https://example.com/page"
                        originWhitelist={originWhitelist}
                        onLoadStart={onLoadStart}
                    />,
                );
            });
        }
        expect(probes.webViewRenders).toBe(1);
        await engineScreen.unmount();
    });

    it('Contract 4: TranscriptEnterWrapper, ThinkingPulseLabel, VoiceBars, and TerminalArrowPad eliminate per-render Animated.Value/isFresh/color churn and stop animations on unmount', async () => {
        // 4a. TranscriptEnterWrapper: gate.isFresh called once (not per re-render); animating row allocates 1 Animated.Value
        const { TranscriptEnterWrapper } = await import('@/components/sessions/transcript/motion/TranscriptEnterWrapper');
        const { TranscriptMotionContext } = await import('@/components/sessions/transcript/motion/TranscriptMotionContext');
        const isFresh = vi.fn(() => false);
        const runtime = {
            config: { preset: 'full' as const, animateNewItemsEnabled: true },
            gate: {
                isFresh,
                consumeFreshness: vi.fn(() => true),
                markPainted: vi.fn(),
            },
        } as any;
        const settledScreen = await renderScreen(
            <TranscriptMotionContext.Provider value={runtime}>
                <TranscriptEnterWrapper id="row-1" createdAt={1000}>
                    <React.Fragment />
                </TranscriptEnterWrapper>
            </TranscriptMotionContext.Provider>,
        );
        for (let i = 0; i < 5; i += 1) {
            await act(async () => {
                settledScreen.update(
                    <TranscriptMotionContext.Provider value={runtime}>
                        <TranscriptEnterWrapper id="row-1" createdAt={1000}>
                            <React.Fragment key={i} />
                        </TranscriptEnterWrapper>
                    </TranscriptMotionContext.Provider>,
                );
            });
        }
        expect(isFresh).toHaveBeenCalledTimes(1);
        expect(probes.animatedValuesCreated).toBe(0);
        await settledScreen.unmount();

        resetProbes();
        const freshRuntime = {
            config: { preset: 'full' as const, animateNewItemsEnabled: true },
            gate: {
                isFresh: vi.fn(() => true),
                consumeFreshness: vi.fn(() => true),
                markPainted: vi.fn(),
            },
        } as any;
        const freshScreen = await renderScreen(
            <TranscriptMotionContext.Provider value={freshRuntime}>
                <TranscriptEnterWrapper id="row-fresh" createdAt={2000}>
                    <React.Fragment />
                </TranscriptEnterWrapper>
            </TranscriptMotionContext.Provider>,
        );
        for (let i = 0; i < 5; i += 1) {
            await act(async () => {
                freshScreen.update(
                    <TranscriptMotionContext.Provider value={freshRuntime}>
                        <TranscriptEnterWrapper id="row-fresh" createdAt={2000}>
                            <React.Fragment key={i} />
                        </TranscriptEnterWrapper>
                    </TranscriptMotionContext.Provider>,
                );
            });
        }
        expect(probes.animatedValuesCreated).toBe(1);
        await freshScreen.unmount();
        expect(probes.animatedTimingStopped).toBeGreaterThanOrEqual(1);

        // 4b. ThinkingPulseLabel: 0 Animated.Value when disabled, 1 across 5 renders when enabled
        resetProbes();
        const { ThinkingPulseLabel } = await import('@/components/sessions/transcript/motion/ThinkingPulseLabel');
        const pulseOff = await renderScreen(<ThinkingPulseLabel label="Idle" enabled={false} />);
        for (let i = 0; i < 4; i += 1) {
            await act(async () => {
                pulseOff.update(<ThinkingPulseLabel label={`Idle ${i}`} enabled={false} />);
            });
        }
        expect(probes.animatedValuesCreated).toBe(0);
        await pulseOff.unmount();

        resetProbes();
        const pulseOn = await renderScreen(<ThinkingPulseLabel label="Thinking" enabled={true} />);
        for (let i = 0; i < 4; i += 1) {
            await act(async () => {
                pulseOn.update(<ThinkingPulseLabel label={`Thinking ${i}`} enabled={true} />);
            });
        }
        expect(probes.animatedValuesCreated).toBe(1);
        await pulseOn.unmount();

        // 4c. VoiceBars: 3 Animated.Values across 5 renders, 0 mount no-op parallel when !isActive, 3 loop stops on unmount
        resetProbes();
        const { VoiceBars } = await import('@/components/ui/status/VoiceBars');
        const vbOff = await renderScreen(<VoiceBars isActive={false} />);
        for (let i = 0; i < 4; i += 1) {
            await act(async () => {
                vbOff.update(<VoiceBars isActive={false} color={i % 2 === 0 ? '#fff' : '#eee'} />);
            });
        }
        expect(probes.animatedValuesCreated).toBe(3);
        expect(probes.animatedParallelStarted).toBe(0);
        await vbOff.unmount();

        resetProbes();
        const vbOn = await renderScreen(<VoiceBars isActive={true} />);
        await vbOn.unmount();
        expect(probes.animatedLoopStopped).toBe(3);

        // 4d. TerminalArrowPad: 3 Animated.Values and 1 resolveThemeColor across 6 cursor updates
        resetProbes();
        const { TerminalArrowPad } = await import('@/components/terminal/embedded/keys/TerminalArrowPad');
        const area = { left: 0, top: 0, width: 360, height: 500 };
        const onArrow = vi.fn();
        const padScreen = await renderScreen(
            <TerminalArrowPad area={area} onArrow={onArrow} cursorRow={{ topPx: 10, bottomPx: 30 } as any} />,
        );
        for (let i = 1; i <= 5; i += 1) {
            await act(async () => {
                padScreen.update(
                    <TerminalArrowPad area={area} onArrow={onArrow} cursorRow={{ topPx: 10 + i * 20, bottomPx: 30 + i * 20 } as any} />,
                );
            });
        }
        expect(probes.animatedValuesCreated).toBe(3);
        expect(probes.resolveThemeColorCalls).toBe(1);
        await padScreen.unmount();
    });

    it('Contract 5: useOverlayMotionAnimation & BrowserDiagnosticsFamilyPanel Intl.NumberFormat caching', async () => {
        // 5a. useOverlayMotionAnimation allocates 1 Animated.Value across 6 renders and stops on unmount
        const { OverlayMotionFrame } = await import('@/components/ui/overlays/motion/overlayMotion');
        const overlayScreen = await renderScreen(
            <OverlayMotionFrame visible={true} kind="popover">
                <React.Fragment />
            </OverlayMotionFrame>,
        );
        for (let i = 0; i < 5; i += 1) {
            await act(async () => {
                overlayScreen.update(
                    <OverlayMotionFrame visible={true} kind="popover">
                        <React.Fragment key={i} />
                    </OverlayMotionFrame>,
                );
            });
        }
        expect(probes.animatedValuesCreated).toBe(1);
        await overlayScreen.unmount();
        expect(probes.animatedTimingStopped).toBeGreaterThanOrEqual(1);

        // 5b. BrowserDiagnosticsFamilyPanel Hermes-safe Intl.NumberFormat constructor-identity cache
        const {
            formatNumber,
            formatDurationMs,
            formatBytes,
            formatBrowserDiagnosticFieldValue,
        } = await import('@/components/browser/diagnostics/BrowserDiagnosticsFamilyPanel');
        const OriginalNumberFormat = Intl.NumberFormat;
        let nfCtorA = 0;
        let nfCtorB = 0;
        const TrackedNFA = function TrackedNFA(locales?: string | string[], options?: Intl.NumberFormatOptions) {
            nfCtorA += 1;
            return new OriginalNumberFormat(locales, options);
        } as unknown as typeof Intl.NumberFormat;
        const TrackedNFB = function TrackedNFB(locales?: string | string[], options?: Intl.NumberFormatOptions) {
            nfCtorB += 1;
            return new OriginalNumberFormat(locales, options);
        } as unknown as typeof Intl.NumberFormat;

        try {
            (Intl as any).NumberFormat = TrackedNFA;
            for (let i = 0; i < 30; i += 1) {
                formatNumber(12345);
                formatDurationMs(2500);
                formatBytes(2048);
                formatBrowserDiagnosticFieldValue(1.2345);
            }
            expect(nfCtorA).toBe(4); // 4 precision buckets constructed once each, reused 30x

            (Intl as any).NumberFormat = TrackedNFB;
            formatNumber(99);
            expect(nfCtorB).toBe(1);

            (Intl as any).NumberFormat = undefined;
            expect(() => formatNumber(1234)).not.toThrow();
            expect(() => formatDurationMs(1500)).not.toThrow();
            expect(() => formatBytes(4096)).not.toThrow();
            expect(() => formatBrowserDiagnosticFieldValue(3.14159)).not.toThrow();
        } finally {
            (Intl as any).NumberFormat = OriginalNumberFormat;
        }
    });
});
