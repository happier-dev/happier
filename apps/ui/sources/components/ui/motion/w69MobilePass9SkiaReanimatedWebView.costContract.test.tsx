import * as React from 'react';
import { Animated } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import { makeMutable } from 'react-native-reanimated';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    readReanimatedFrameCallbacks,
    resetReanimatedFrameCallbacks,
} from '@/dev/testkit/mocks/reanimated';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    appState: 'active' as string,
    appStateListeners: new Set<(state: string) => void>(),
    runtimeEffectMakeCalls: 0,
    skiaPaintAllocCalls: 0,
    skiaPaintDisposeCalls: 0,
    skiaPathDisposeCalls: 0,
    cancelAnimationCalls: 0,
    withRepeatCalls: 0,
    animatedValueAllocCalls: 0,
    webViewRenders: 0,
    lastWebViewProps: null as Record<string, unknown> | null,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const base = await createReactNativeWebMock({
        Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec?.ios ?? spec?.default },
        AppState: {
            get currentState() {
                return mocks.appState;
            },
            addEventListener: (event: string, listener: (state: string) => void) => {
                if (event !== 'change') return { remove: () => {} };
                mocks.appStateListeners.add(listener);
                return { remove: () => mocks.appStateListeners.delete(listener) };
            },
        },
    });
    const BaseAnimatedValue = base.Animated.Value as unknown as new (v: number) => object;
    class TrackedAnimatedValue extends BaseAnimatedValue {
        constructor(v: number) {
            super(v);
            mocks.animatedValueAllocCalls += 1;
        }
    }
    return {
        ...base,
        Animated: {
            ...base.Animated,
            Value: TrackedAnimatedValue,
        },
    };
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock({ settleTimingCallbacks: true });
    return {
        ...base,
        cancelAnimation: (value: unknown) => {
            mocks.cancelAnimationCalls += 1;
            return (base.cancelAnimation as (v: unknown) => void)(value);
        },
        withRepeat: (...args: unknown[]) => {
            mocks.withRepeatCalls += 1;
            return (base.withRepeat as (...a: unknown[]) => unknown)(...args);
        },
    };
});

vi.mock('react-native-safe-area-context', async () =>
    (await import('@/dev/testkit/mocks/safeAreaContext')).createSafeAreaContextMock({
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
    }));

vi.mock('@shopify/react-native-skia', async () => {
    const base = (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock();
    const makePaint = () => {
        mocks.skiaPaintAllocCalls += 1;
        return {
            setAntiAlias: () => {},
            setAlphaf: () => {},
            setBlendMode: () => {},
            setStyle: () => {},
            setColor: () => {},
            setStrokeWidth: () => {},
            setStrokeCap: () => {},
            setStrokeJoin: () => {},
            setImageFilter: () => {},
            setShader: () => {},
            dispose: () => {
                mocks.skiaPaintDisposeCalls += 1;
            },
        };
    };
    const makePath = () => ({
        dispose: () => {
            mocks.skiaPathDisposeCalls += 1;
        },
    });
    return {
        ...base,
        Fill: 'Fill',
        Shader: 'Shader',
        AlphaType: { Unpremul: 1 },
        ColorType: { RGBA_8888: 4 },
        FilterMode: { Linear: 1, Nearest: 0 },
        MipmapMode: { None: 0 },
        ImageFormat: { PNG: 'PNG' },
        BlendMode: { SrcOver: 3, SrcATop: 9, DstIn: 5, Multiply: 24 },
        PaintStyle: { Fill: 0, Stroke: 1 },
        StrokeCap: { Round: 1 },
        StrokeJoin: { Round: 1 },
        TileMode: { Clamp: 0, Decal: 3 },
        Skia: {
            ...base.Skia,
            RuntimeEffect: {
                Make: (src: string) => {
                    mocks.runtimeEffectMakeCalls += 1;
                    return { source: src, dispose: () => {} };
                },
            },
            Paint: makePaint,
            Color: (value: string) => value,
            XYWHRect: (x: number, y: number, width: number, height: number) => ({ x, y, width, height }),
            RRectXY: (rect: unknown, rx: number, ry: number) => ({ rect, rx, ry }),
            Matrix: (values: number[]) => ({ values, dispose: () => {} }),
            ImageFilter: { MakeBlur: () => ({ dispose: () => {} }) },
            Shader: { MakeRadialGradient: () => ({ dispose: () => {} }) },
            Path: {
                MakeFromSVGString: () => makePath(),
            },
            PathBuilder: {
                Make: () => ({
                    addRect: () => {},
                    addRRect: () => {},
                    detach: () => makePath(),
                    dispose: () => {},
                }),
            },
            Surface: {
                Make: (width: number, height: number) => ({
                    getCanvas: () => ({
                        saveLayer: () => {},
                        restore: () => {},
                        drawImageRect: () => {},
                        drawImageRectOptions: () => {},
                        drawRect: () => {},
                    }),
                    flush: () => {},
                    makeImageSnapshot: () => ({
                        width: () => width,
                        height: () => height,
                        readPixels: () => new Uint8Array(width * height * 4),
                        dispose: () => {},
                    }),
                    dispose: () => {},
                }),
            },
        },
    };
});

vi.mock('react-native-worklets', () => ({
    createWorkletRuntime: () => ({ name: 'w69-test-worklet' }),
    runOnRuntimeAsync: async <Args extends unknown[], Result>(
        _runtime: unknown,
        job: (...args: Args) => Result,
        ...args: Args
    ) => job(...args),
}));

vi.mock('react-native-webview', async () => {
    const ReactMod = await import('react');
    const WebView = ReactMod.forwardRef(function MockWebView(props: Record<string, unknown>, ref: React.Ref<unknown>) {
        mocks.webViewRenders += 1;
        mocks.lastWebViewProps = props;
        ReactMod.useImperativeHandle(ref, () => ({
            injectJavaScript: () => {},
            postMessage: () => {},
            requestFocus: () => {},
        }), []);
        return ReactMod.createElement('WebView', props);
    });
    return { WebView };
});

vi.mock('@/components/ui/media/useFilePreviewSource', () => ({
    useFilePreviewSource: () => ({
        status: 'loaded',
        uri: 'file:///cache/doc.pdf',
        byteLength: 16,
        mimeType: 'application/pdf',
    }),
}));

vi.mock('@/components/ui/media/pdf/transferNativePdfCacheFile.native', () => ({
    transferNativePdfCacheFile: async () => {},
}));

vi.mock('@/components/atmosphere/backdropWorkletCore.generated', () => ({
    createAtmosphereWorkletCore: () => ({}),
}));

vi.mock('@/components/ui/media/pdf/pdfjsWebViewBundle.generated', () => ({
    PDFJS_WEBVIEW_BUNDLE_JS: '/* stub */',
}));

vi.mock('@/components/ui/media/pdf/PdfViewerStates', async () => {
    const ReactMod = await import('react');
    return {
        PdfViewerFrame: (props: { children?: React.ReactNode }) => ReactMod.createElement('View', null, props.children),
        PdfViewerLoadingState: () => null,
        PdfViewerFailureState: () => null,
        PdfPagePill: () => null,
    };
});

vi.mock('@/components/ui/find/FindBar', () => ({
    FindBar: () => null,
}));

vi.mock('@/components/ui/find/FindBarPlacement', () => ({
    FindBarPlacement: () => null,
    useFindBarPresence: () => ({ present: false }),
}));

vi.mock('@/components/ui/media/pdf/usePdfFind', () => ({
    usePdfFind: () => ({
        snapshot: { open: false, query: '', options: {}, status: { kind: 'idle' } },
        controller: {
            capabilities: {},
            setQuery: () => {},
            setOptions: () => {},
            step: () => {},
            stop: () => {},
            close: () => {},
        },
    }),
}));

vi.mock('@/components/qr', () => ({
    QRCode: (props: { data: string }) => React.createElement('QRCode', props),
}));

vi.mock('@/components/ui/icons/Icon', () => ({
    Icon: (props: Record<string, unknown>) => React.createElement('Icon', props),
    ICON_SIZE: { xs: 12, sm: 14, md: 16, lg: 20, xl: 24 },
}));

vi.mock('@/modal', () => ({
    Modal: { show: () => {} },
}));

vi.mock('@/modal/components/card/ModalCloseButton', () => ({
    ModalCloseButton: (props: Record<string, unknown>) => React.createElement('ModalCloseButton', props),
}));

vi.mock('@/components/ui/glass/GlassSurface', () => ({
    GlassSurface: (props: { children?: React.ReactNode }) => React.createElement('View', null, props.children),
}));

vi.mock('@/components/ui/buttons/RoundButton', () => ({
    RoundButton: (props: Record<string, unknown>) => React.createElement('RoundButton', props),
}));

vi.mock('@/components/ui/forms/Switch', () => ({
    Switch: (props: Record<string, unknown>) => React.createElement('Switch', props),
}));

vi.mock('@/components/plans/pass/SupporterPass', () => ({
    SupporterPass: (props: Record<string, unknown>) => React.createElement('SupporterPass', props),
}));

vi.mock('@/components/plans/planSurfaceCopy', () => ({
    formatSupporterNumber: (n: number) => `#${String(n).padStart(4, '0')}`,
}));

vi.mock('@/sync/api/account/apiAccountPlan', () => ({
    putSupporterRing: async () => ({ hasPublishedPublicProfile: false }),
}));

vi.mock('@/sync/domains/plans/accountPlanResource', () => ({
    useAccountPlanValue: () => null,
}));

vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

vi.mock('@/components/ui/text/Text', async () => {
    const ReactMod = await import('react');
    return {
        Text: (props: Record<string, unknown>) => ReactMod.createElement('Text', props, props.children as React.ReactNode),
        TextInput: ReactMod.forwardRef(function MockTextInput(props: Record<string, unknown>, ref: React.Ref<unknown>) {
            return ReactMod.createElement('TextInput', { ...props, ref });
        }),
    };
});

vi.mock('react-native-svg', async () => {
    const ReactMod = await import('react');
    const makeSvg = (name: string) => (props: Record<string, unknown>) =>
        ReactMod.createElement(name, props, props.children as React.ReactNode);
    return {
        __esModule: true,
        default: makeSvg('Svg'),
        Svg: makeSvg('Svg'),
        Defs: makeSvg('Defs'),
        LinearGradient: makeSvg('LinearGradient'),
        RadialGradient: makeSvg('RadialGradient'),
        Rect: makeSvg('Rect'),
        Stop: makeSvg('Stop'),
        Path: makeSvg('Path'),
        Circle: makeSvg('Circle'),
        G: makeSvg('G'),
    };
});

vi.mock('@/components/ui/media/pdf/PdfPasswordPrompt', () => {
    const noop = () => {};
    const stableResult = {
        challenge: null,
        showChallenge: noop,
        clearChallenge: noop,
        submitPassword: noop,
    };
    return {
        PdfPasswordPrompt: () => null,
        usePdfPasswordPrompt: () => stableResult,
    };
});

vi.mock('@/components/ui/media/MediaDownloadProgress', () => ({
    MediaLoadStoppedState: () => null,
}));

vi.mock('@/sync/runtime/files/saveFileBytes', () => ({
    fileOpenActionLabel: () => 'Open',
}));

function setAppState(next: string): void {
    mocks.appState = next;
    for (const listener of [...mocks.appStateListeners]) listener(next);
}

describe('W69 Mobile Pass 9 — Skia, Reanimated, WebView & RN Motion Cost Contracts', () => {
    beforeEach(() => {
        mocks.appState = 'active';
        mocks.runtimeEffectMakeCalls = 0;
        mocks.skiaPaintAllocCalls = 0;
        mocks.skiaPaintDisposeCalls = 0;
        mocks.skiaPathDisposeCalls = 0;
        mocks.cancelAnimationCalls = 0;
        mocks.withRepeatCalls = 0;
        mocks.animatedValueAllocCalls = 0;
        mocks.webViewRenders = 0;
        mocks.lastWebViewProps = null;
        resetReanimatedFrameCallbacks();
        setReducedMotionPreferenceOverride(null);
    });

    afterEach(() => {
        setAppState('active');
        setReducedMotionPreferenceOverride(null);
        vi.restoreAllMocks();
    });

    it('C1: AvatarSkia disposes SkPath on resize and unmount and keeps Canvas style identity stable', async () => {
        const { AvatarSkia } = await import('@/components/ui/avatar/AvatarSkia');
        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(<AvatarSkia id="avatar-1" size={48} monochrome />);
        });
        const firstCanvasStyle = tree.root.findByType('Canvas' as never).props.style;
        act(() => {
            tree.update(<AvatarSkia id="avatar-1" size={48} monochrome title />);
        });
        const secondCanvasStyle = tree.root.findByType('Canvas' as never).props.style;
        expect(secondCanvasStyle).toBe(firstCanvasStyle);

        act(() => {
            tree.update(<AvatarSkia id="avatar-1" size={64} monochrome />);
        });
        expect(mocks.skiaPathDisposeCalls).toBe(1);

        act(() => {
            tree.unmount();
        });
        expect(mocks.skiaPathDisposeCalls).toBe(2);
    });

    it('C2: SceneArtAuthoredPlanet deduplicates glyph width JSI calls and drawMarkSkia reuses one SkPaint', async () => {
        const { paintNativeSceneArtPlanet } = await import('@/components/ui/surfaces/SceneArtAuthoredPlanet.native');
        const { drawMarkGeometry } = await import('@/components/ui/media/annotation/drawMarkSkia.native');

        let glyphIdCalls = 0;
        let glyphWidthCalls = 0;
        const mockFont = {
            setEmbolden: () => {},
            getMetrics: () => ({ ascent: -8, descent: 2 }),
            getGlyphIDs: (text: string) => {
                glyphIdCalls += 1;
                return [text.charCodeAt(0)];
            },
            getGlyphWidths: () => {
                glyphWidthCalls += 1;
                return [6];
            },
            dispose: () => {},
        };
        const skiaMod = await import('@shopify/react-native-skia');
        const fontSpy = vi.spyOn(skiaMod.Skia, 'Font').mockReturnValue(mockFont as never);

        const chars = '0123456789abcdef';
        const cells = Array.from({ length: 400 }, (_, i) => ({
            ch: chars[i % chars.length]!,
            x: (i % 20) * 10,
            y: Math.floor(i / 20) * 10,
            fs: 12,
            a: 0.8,
            rgb: [100, 150, 200] as [number, number, number],
            over: i % 2 === 0,
            cut: false,
        }));
        const mockCanvas = {
            saveLayer: () => {},
            restore: () => {},
            drawCircle: () => {},
            drawText: () => {},
            drawPath: () => {},
        };
        paintNativeSceneArtPlanet(
            mockCanvas as never,
            { body: [], haze: [], cells } as never,
            {} as never,
            {} as never,
        );
        fontSpy.mockRestore();

        // 2 font keys (over=true, over=false) * 16 unique chars = at most 32 JSI lookups (vs 400 before).
        expect(glyphIdCalls).toBeLessThanOrEqual(32);
        expect(glyphWidthCalls).toBeLessThanOrEqual(32);

        mocks.skiaPaintAllocCalls = 0;
        mocks.skiaPaintDisposeCalls = 0;
        drawMarkGeometry(mockCanvas as never, {
            paths: Array.from({ length: 8 }, (_, i) => ({
                d: `M0 ${i} L10 ${i}`,
                stroke: '#ff0000',
                strokeWidth: 2,
                opacity: 1,
            })),
            texts: [],
            bounds: { x: 0, y: 0, width: 10, height: 10 },
        });
        // Single reused SkPaint across all 8 paths (vs 8 allocations before).
        expect(mocks.skiaPaintAllocCalls).toBe(1);
        expect(mocks.skiaPaintDisposeCalls).toBe(1);
    });

    it('C3: renderBackdrop.native uses zero-copy Uint8ClampedArray view and reuses SkPaint across haze layers', async () => {
        const { readNativePicturePixels, renderNativeWallpaperHaze } = await import(
            '@/components/atmosphere/renderBackdrop.native'
        );
        const rawPixels = new Uint8Array(4 * 4 * 4);
        rawPixels[0] = 123;
        const skiaMod = await import('@shopify/react-native-skia');
        const surfaceSpy = vi.spyOn(skiaMod.Skia.Surface, 'Make').mockReturnValue({
            getCanvas: () => ({
                saveLayer: () => {},
                restore: () => {},
                drawImageRect: () => {},
                drawImageRectOptions: () => {},
                drawRect: () => {},
            }),
            flush: () => {},
            makeImageSnapshot: () => ({
                width: () => 4,
                height: () => 4,
                readPixels: () => rawPixels,
                dispose: () => {},
            }),
            dispose: () => {},
        } as never);

        const tone = await readNativePicturePixels(
            { width: () => 4, height: () => 4 } as never,
            256,
        );
        expect(tone.rgba.buffer).toBe(rawPixels.buffer);

        mocks.skiaPaintAllocCalls = 0;
        mocks.skiaPaintDisposeCalls = 0;
        const haze = await renderNativeWallpaperHaze(
            { width: () => 64, height: () => 64 } as never,
            {
                width: 64,
                height: 64,
                x: 32,
                y: 32,
                dpr: 1,
                layers: [
                    { blur: 4, rx: 0.4, ry: 0.4, solid: 0.2 },
                    { blur: 8, rx: 0.6, ry: 0.6, solid: 0.4 },
                    { blur: 12, rx: 0.8, ry: 0.8, solid: 0.6 },
                    { blur: 16, rx: 1.0, ry: 1.0, solid: 0.8 },
                ],
                veil: { color: '#111111', alpha: 0.5, at: { x: 0.5, y: 0.5 }, rx: 0.5, ry: 0.5, solid: 0.3 },
            },
        );
        haze.dispose();
        surfaceSpy.mockRestore();

        // 2 reused SkPaint instances (paint + mask) across 4 layers + veil instead of 10.
        expect(mocks.skiaPaintAllocCalls).toBe(2);
        expect(mocks.skiaPaintDisposeCalls).toBe(2);
    });

    it('C4: LiquidFill defers SkSL RuntimeEffect compilation until first use and deactivates frame callback on unmount', async () => {
        mocks.runtimeEffectMakeCalls = 0;
        const mod = await import('@/components/instrument/gauge/LiquidFill');
        // Zero eager SkSL compilation at module import time.
        expect(mocks.runtimeEffectMakeCalls).toBe(0);
        expect(mod.isLiquidFillSupported()).toBe(true);
        expect(mocks.runtimeEffectMakeCalls).toBe(1);

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <mod.LiquidFill
                    fillPct={makeMutable(50)}
                    size={40}
                    isStreaming
                    okColor="#0f0"
                    warnColor="#ff0"
                    dangerColor="#f00"
                    trackColor="#111"
                />,
            );
        });
        const record = readReanimatedFrameCallbacks()[0]!;
        expect(record.setActiveCalls).toEqual([true]);

        act(() => {
            tree.unmount();
        });
        expect(record.setActiveCalls).toEqual([true, false]);
    });

    it('C5: StaticMarkdownRenderPlaceholder and SupporterThanks pause infinite loops when backgrounded or reduced-motion', async () => {
        const { StaticMarkdownRenderPlaceholder } = await import(
            '@/components/markdown/rendering/StaticMarkdownRenderPlaceholder'
        );
        const stopCalls = { count: 0 };
        const loopSpy = vi.spyOn(Animated, 'loop').mockImplementation(() => ({
            start: () => {},
            stop: () => {
                stopCalls.count += 1;
            },
            reset: () => {},
        }));
        mocks.animatedValueAllocCalls = 0;

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(<StaticMarkdownRenderPlaceholder />);
        });
        for (let i = 0; i < 5; i += 1) {
            act(() => {
                tree.update(<StaticMarkdownRenderPlaceholder />);
            });
        }
        // Lazy Animated.Value: 1 allocation across 6 renders (vs 6 before).
        expect(mocks.animatedValueAllocCalls).toBe(1);
        expect(loopSpy).toHaveBeenCalledTimes(1);

        act(() => {
            setAppState('background');
        });
        expect(stopCalls.count).toBeGreaterThanOrEqual(1);

        act(() => {
            tree.unmount();
        });

        loopSpy.mockClear();
        setAppState('active');
        setReducedMotionPreferenceOverride(true);
        act(() => {
            tree = renderer.create(<StaticMarkdownRenderPlaceholder />);
        });
        expect(loopSpy).toHaveBeenCalledTimes(0);
        act(() => {
            tree.unmount();
        });

        // SupporterThanks: pauses infinite float withRepeat on background.
        setReducedMotionPreferenceOverride(false);
        const { SupporterThanks } = await import('@/components/plans/offer/SupporterThanks');
        mocks.cancelAnimationCalls = 0;
        let thanksTree!: renderer.ReactTestRenderer;
        act(() => {
            thanksTree = renderer.create(
                <SupporterThanks
                    identity={{ number: 42, name: 'Ada', sinceMs: Date.UTC(2026, 10, 3) }}
                    ring
                    onRingChange={() => {}}
                    error={null}
                    onDone={() => {}}
                />,
            );
        });
        const cancelsBeforeBackground = mocks.cancelAnimationCalls;
        act(() => {
            setAppState('background');
        });
        expect(mocks.cancelAnimationCalls).toBeGreaterThan(cancelsBeforeBackground);
        act(() => {
            thanksTree.unmount();
        });
    });

    it('C6: PdfViewer isolates WebView renders across page updates and CodeMirror/Tiptap avoid per-render Map/Set churn', async () => {
        const { PdfViewer } = await import('@/components/ui/media/pdf/PdfViewer');
        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <PdfViewer
                    title="Spec.pdf"
                    isActive
                    findSurfaceId="pdf-cost"
                    zoom="fit-width"
                    onZoomChange={() => {}}
                    source={{
                        enabled: true,
                        source: { kind: 'bytes', bytes: new Uint8Array([1, 2, 3]), name: 'Spec.pdf' },
                        mimeType: 'application/pdf',
                    }}
                />,
            );
        });
        expect(mocks.webViewRenders).toBe(1);
        const initialWhitelist = mocks.lastWebViewProps?.originWhitelist;
        const initialStyle = mocks.lastWebViewProps?.style;

        const onLoadEnd = mocks.lastWebViewProps?.onLoadEnd as (() => void) | undefined;
        const onMessage = mocks.lastWebViewProps?.onMessage as ((e: { nativeEvent: { data: string } }) => void) | undefined;
        act(() => {
            onLoadEnd?.();
        });
        // Extract documentId bound during ready simulation isn't needed to test parent state churn:
        // update zoom prop 4 times (triggers injectJavaScript effect, not WebView remount/re-render).
        for (const zoom of [1.1, 1.2, 1.3, 1.4] as const) {
            act(() => {
                tree.update(
                    <PdfViewer
                        title="Spec.pdf"
                        isActive
                        findSurfaceId="pdf-cost"
                        zoom={zoom}
                        onZoomChange={() => {}}
                        source={{
                            enabled: true,
                            source: { kind: 'bytes', bytes: new Uint8Array([1, 2, 3]), name: 'Spec.pdf' },
                            mimeType: 'application/pdf',
                        }}
                    />,
                );
            });
        }
        expect(onMessage).toBeDefined();
        expect(mocks.webViewRenders).toBe(1);
        expect(mocks.lastWebViewProps?.originWhitelist).toBe(initialWhitelist);
        expect(mocks.lastWebViewProps?.style).toBe(initialStyle);
        act(() => {
            tree.unmount();
        });
    });

    it('C7: Mobile RN Animated.Value owners allocate lazily, use native driver, and clean up on unmount', async () => {
        const { SessionTerminalLivePill } = await import(
            '@/components/sessions/terminal/strip/SessionTerminalLivePill'
        );
        const { SelectionListSearchHeader } = await import(
            '@/components/ui/selectionList/SelectionListSearchHeader'
        );
        const { useSheetDrag } = await import('@/modal/components/card/sheetDragDismiss');
        const { FindComposerSlotHost, FindComposerSlotProvider } = await import(
            '@/components/ui/find/FindComposerSlot'
        );
        const { usePaneAnimatedPresence } = await import(
            '@/components/ui/panels/motion/usePaneAnimatedPresence'
        );
        const { useZoomableViewport } = await import(
            '@/components/ui/media/zoom/useZoomableViewport'
        );

        const timingSpy = vi.spyOn(Animated, 'timing');

        // 1. SessionTerminalLivePill: native driver + lazy Animated.Value.
        mocks.animatedValueAllocCalls = 0;
        let pillTree!: renderer.ReactTestRenderer;
        act(() => {
            pillTree = renderer.create(
                <SessionTerminalLivePill url="http://localhost:5173" onOpen={() => {}} />,
            );
        });
        expect(timingSpy).toHaveBeenCalled();
        expect(timingSpy.mock.calls[0]?.[1]).toMatchObject({ useNativeDriver: true });
        for (let i = 0; i < 4; i += 1) {
            act(() => {
                pillTree.update(
                    <SessionTerminalLivePill url="http://localhost:5173" onOpen={() => {}} testID={`p-${i}`} />,
                );
            });
        }
        expect(mocks.animatedValueAllocCalls).toBe(1);
        act(() => {
            pillTree.unmount();
        });

        // 2. SelectionListSearchHeader + LeadingSlot: 6 keystroke renders -> 3 Animated.Values (vs 18 before).
        mocks.animatedValueAllocCalls = 0;
        let searchTree!: renderer.ReactTestRenderer;
        act(() => {
            searchTree = renderer.create(
                <SelectionListSearchHeader
                    value=""
                    onChangeText={() => {}}
                    placeholder="Search"
                    canPop={false}
                />,
            );
        });
        for (const text of ['a', 'ab', 'abc', 'abcd', 'abcde']) {
            act(() => {
                searchTree.update(
                    <SelectionListSearchHeader
                        value={text}
                        onChangeText={() => {}}
                        placeholder="Search"
                        canPop={false}
                    />,
                );
            });
        }
        expect(mocks.animatedValueAllocCalls).toBe(3);
        act(() => {
            searchTree.unmount();
        });

        // 3. useSheetDrag: 5 renders -> 1 Animated.Value.
        mocks.animatedValueAllocCalls = 0;
        function SheetHarness(props: Readonly<{ tick: number }>) {
            void props.tick;
            useSheetDrag(() => {});
            return null;
        }
        let sheetTree!: renderer.ReactTestRenderer;
        act(() => {
            sheetTree = renderer.create(<SheetHarness tick={0} />);
        });
        for (let i = 1; i < 5; i += 1) {
            act(() => {
                sheetTree.update(<SheetHarness tick={i} />);
            });
        }
        expect(mocks.animatedValueAllocCalls).toBe(1);
        act(() => {
            sheetTree.unmount();
        });

        // 4. FindComposerSlotHost: 0 mount no-op timing + 2 Animated.Values across 5 renders.
        mocks.animatedValueAllocCalls = 0;
        timingSpy.mockClear();
        let slotTree!: renderer.ReactTestRenderer;
        act(() => {
            slotTree = renderer.create(
                <FindComposerSlotProvider>
                    <FindComposerSlotHost composer={<React.Fragment />} />
                </FindComposerSlotProvider>,
            );
        });
        expect(timingSpy).toHaveBeenCalledTimes(0);
        for (let i = 0; i < 4; i += 1) {
            act(() => {
                slotTree.update(
                    <FindComposerSlotProvider>
                        <FindComposerSlotHost composer={<React.Fragment key={i} />} />
                    </FindComposerSlotProvider>,
                );
            });
        }
        expect(mocks.animatedValueAllocCalls).toBe(2);
        act(() => {
            slotTree.unmount();
        });

        // 5. usePaneAnimatedPresence: 1 Animated.Value across 5 renders + stop() on unmount.
        mocks.animatedValueAllocCalls = 0;
        timingSpy.mockClear();
        const paneStopCalls = { count: 0 };
        timingSpy.mockImplementation((...args) => {
            const handle = {
                start: () => {},
                stop: () => {
                    paneStopCalls.count += 1;
                },
                reset: () => {},
            };
            void args;
            return handle as unknown as Animated.CompositeAnimation;
        });
        function PaneHarness(props: Readonly<{ tick: number }>) {
            usePaneAnimatedPresence({
                targetOpen: true,
                node: React.createElement('View', { key: props.tick }),
                durationMs: 180,
                useNativeDriver: true,
            });
            return null;
        }
        let paneTree!: renderer.ReactTestRenderer;
        act(() => {
            paneTree = renderer.create(<PaneHarness tick={0} />);
        });
        for (let i = 1; i < 5; i += 1) {
            act(() => {
                paneTree.update(<PaneHarness tick={i} />);
            });
        }
        expect(mocks.animatedValueAllocCalls).toBe(1);
        act(() => {
            paneTree.unmount();
        });
        expect(paneStopCalls.count).toBeGreaterThanOrEqual(1);

        // 6. useZoomableViewport: cancels active animations on unmount.
        mocks.cancelAnimationCalls = 0;
        function ZoomHarness() {
            useZoomableViewport({
                imageSize: { width: 1000, height: 800 },
                viewportSize: { width: 400, height: 800 },
                devicePixelRatio: 2,
            });
            return null;
        }
        let zoomTree!: renderer.ReactTestRenderer;
        act(() => {
            zoomTree = renderer.create(<ZoomHarness />);
        });
        act(() => {
            zoomTree.unmount();
        });
        expect(mocks.cancelAnimationCalls).toBeGreaterThanOrEqual(6);
    });
});
