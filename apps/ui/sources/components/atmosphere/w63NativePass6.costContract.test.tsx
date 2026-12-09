import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { createLoadingMarkScene, glyphFrame, loadingMarkSize } from '@happier-dev/brand/glyph-scene';
import type { MomentVectorCommand } from '@happier-dev/brand/planet-moments';
import { storage } from '@/sync/domains/state/storageStore';

const probes = vi.hoisted(() => ({
    sharedValues: 0,
    animatedStyles: 0,
    derivedValues: 0,
    hostActivelyViewedEffects: 0,
    pathBuilds: 0,
    xywhRects: 0,
    glyphIdCalls: 0,
    glyphWidthCalls: 0,
    fontMetricsCalls: 0,
    skiaColorCalls: 0,
    expoImageSources: [] as unknown[],
    expoImageOnLoads: [] as unknown[],
    expoImageStyles: [] as unknown[],
    hostedNativeViewOnMessages: [] as unknown[],
    hostedNativeViewSources: [] as unknown[],
    backdropFrameCount: 0,
    backdropEmitNextFrame: null as (() => void) | null,
}));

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
        useAnimatedStyle: (updater: () => Record<string, unknown>, _deps?: readonly unknown[]) => {
            probes.animatedStyles += 1;
            return base.useAnimatedStyle(updater);
        },
        useDerivedValue: <T,>(updater: () => T, _deps?: readonly unknown[]) => {
            probes.derivedValues += 1;
            return base.useDerivedValue(updater);
        },
    };
});

vi.mock('@/utils/runtime/useHostActivelyViewed', async () => {
    const actual = await vi.importActual<typeof import('@/utils/runtime/useHostActivelyViewed')>(
        '@/utils/runtime/useHostActivelyViewed',
    );
    return {
        ...actual,
        useHostActivelyViewedEffect: (
            effect: (viewed: boolean) => void | (() => void),
            deps: readonly unknown[],
        ) => {
            probes.hostActivelyViewedEffects += 1;
            return actual.useHostActivelyViewedEffect(effect, deps);
        },
    };
});

vi.mock('expo-image', () => ({
    Image: (props: Record<string, unknown>) => {
        probes.expoImageSources.push(props.source);
        probes.expoImageOnLoads.push(props.onLoad);
        probes.expoImageStyles.push(props.style);
        return React.createElement('ExpoImage', props);
    },
}));

vi.mock('expo-modules-core', () => {
    const nativeModule = {
        goBack: vi.fn().mockResolvedValue(true),
        postHostMessage: vi.fn().mockResolvedValue(true),
        registerInlineDocument: vi.fn().mockResolvedValue({ kind: 'registered' }),
        unregisterInlineDocument: vi.fn().mockReturnValue(true),
    };
    const NativeView = React.forwardRef((props: Record<string, unknown>, _ref) => {
        probes.hostedNativeViewOnMessages.push(props.onMessage);
        probes.hostedNativeViewSources.push(props.inlineDocumentHandleToken ?? props.artifactHandleToken);
        return React.createElement('HostedWebNativeView', props);
    });
    return {
        requireOptionalNativeModule: () => null,
        requireNativeModule: () => nativeModule,
        requireNativeViewManager: () => NativeView,
    };
});

vi.mock('@/components/atmosphere/glyph/glyphAtlas.native', async () => {
    const { createGlyphAtlasRasterMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    return { glyphAtlas: createGlyphAtlasRasterMock };
});

vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaGlyphMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    const base = createReactNativeSkiaGlyphMock();
    const imageCache = new Map<string, { width: () => number; height: () => number; dispose: () => void }>();
    const parseColor = (s: string | Float32Array): Float32Array => {
        if (s instanceof Float32Array) return s;
        return new Float32Array([1, 1, 1, 1]);
    };
    const makePath = (parts: unknown[] = []) => ({
        parts: [...parts],
        dispose() {},
        reset() {
            this.parts = [];
        },
        addCircle(cx: number, cy: number, r: number) {
            this.parts.push(['circle', cx, cy, r]);
        },
        addRRect() {},
        addOval() {},
        addArc() {},
        setFillType() {},
        build() {
            probes.pathBuilds += 1;
            return makePath(this.parts);
        },
        detach() {
            probes.pathBuilds += 1;
            return makePath(this.parts);
        },
    });
    const makePaint = () => {
        const inner = base.Skia.Paint();
        return {
            ...inner,
            setStyle() {},
            setStrokeWidth() {},
            setBlendMode() {},
            setColor() {},
            setAlphaf() {},
            setShader() {},
            setPathEffect() {},
        };
    };
    return {
        ...base,
        BlendMode: { ...base.BlendMode, SrcOver: 'src-over', Modulate: 'modulate', DstIn: 'dst-in' },
        PaintStyle: { Fill: 'fill', Stroke: 'stroke' },
        FillType: { Winding: 'winding', EvenOdd: 'evenodd' },
        ClipOp: { ...base.ClipOp, Intersect: 'intersect', Difference: 'difference' },
        FilterMode: { Linear: 'linear', Nearest: 'nearest' },
        MipmapMode: { Linear: 'linear', None: 'none' },
        TileMode: { Clamp: 'clamp', Repeat: 'repeat' },
        Skia: {
            ...base.Skia,
            Color: (value: string) => {
                probes.skiaColorCalls += 1;
                return parseColor(value);
            },
            Paint: makePaint,
            XYWHRect: (x: number, y: number, width: number, height: number) => {
                probes.xywhRects += 1;
                return { x, y, width, height };
            },
            RRectXY: (rect: unknown, r: number) => ({ rect, r }),
            PathBuilder: { Make: () => makePath() },
            PathEffect: { MakeDash: () => ({ dispose() {} }) },
            Font: (_face: unknown, size: number) => ({
                dispose() {},
                getMetrics: () => {
                    probes.fontMetricsCalls += 1;
                    return { ascent: -size * 0.8, descent: size * 0.2 };
                },
                getGlyphIDs: (text: string) => {
                    probes.glyphIdCalls += 1;
                    return Array.from(text, (ch) => ch.charCodeAt(0));
                },
                getGlyphWidths: (ids: number[]) => {
                    probes.glyphWidthCalls += 1;
                    return ids.map(() => size * 0.6);
                },
            }),
        },
        useImage: (uri: string | null) => {
            if (!uri) return null;
            let cached = imageCache.get(uri);
            if (!cached) {
                cached = { width: () => 8, height: () => 4, dispose() {} };
                imageCache.set(uri, cached);
            }
            return cached;
        },
    };
});

vi.mock('./renderBackdrop.native', () => ({
    NATIVE_TONE_SIDE: 64,
    readNativePicturePixels: async () => ({ rgba: new Uint8ClampedArray(16), w: 2, h: 2 }),
    acquireNativeBackdrop: (request: { source: { localId?: string } }) => ({
        promise: Promise.resolve(request.source.localId ?? 'backdrop-uri'),
        release() {},
    }),
    createNativeBackdropTransition: async () => ({
        frame: async (_t: number) => {
            probes.backdropFrameCount += 1;
            return { dispose() {} };
        },
        dispose: async () => {},
    }),
}));

afterEach(() => {
    vi.useRealTimers();
    probes.sharedValues = 0;
    probes.animatedStyles = 0;
    probes.derivedValues = 0;
    probes.hostActivelyViewedEffects = 0;
    probes.pathBuilds = 0;
    probes.xywhRects = 0;
    probes.glyphIdCalls = 0;
    probes.glyphWidthCalls = 0;
    probes.fontMetricsCalls = 0;
    probes.skiaColorCalls = 0;
    probes.expoImageSources.length = 0;
    probes.expoImageOnLoads.length = 0;
    probes.expoImageStyles.length = 0;
    probes.hostedNativeViewOnMessages.length = 0;
    probes.hostedNativeViewSources.length = 0;
    probes.backdropFrameCount = 0;
});

describe('W63-NATIVE-P6 native iOS/Android/Skia/RN cost contracts', () => {
    it('1. idle ThemePreferenceTransitionHost mounts 0 Reanimated worklets/sharedValues and 0 root homeAtmosphere re-renders', async () => {
        const { ThemePreferenceTransitionHost } = await import(
            '@/components/settings/appearance/ThemePreferenceTransitionHost.native'
        );
        let hostCommits = 0;
        const screen = await renderScreen(
            <React.Profiler id="w63-theme-host" onRender={() => { hostCommits += 1; }}>
                <ThemePreferenceTransitionHost>
                    <>{'root-app'}</>
                </ThemePreferenceTransitionHost>
            </React.Profiler>,
            { createNodeMock: () => ({}) },
        );
        try {
            expect(hostCommits).toBe(1);
            // Idle root must not allocate Reanimated shared values or animated styles.
            expect(probes.sharedValues).toBe(0);
            expect(probes.animatedStyles).toBe(0);

            const previousAtmosphere = storage.getState().settings.homeAtmosphere;
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    settings: {
                        ...state.settings,
                        homeAtmosphere: {
                            ...state.settings.homeAtmosphere,
                            moments: {
                                ...state.settings.homeAtmosphere.moments,
                                themeSwitch: !state.settings.homeAtmosphere.moments.themeSwitch,
                            },
                        },
                    },
                }));
            });
            // Changing homeAtmosphere must NOT re-render the idle root ThemePreferenceTransitionHost.
            expect(hostCommits).toBe(1);
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    settings: {
                        ...state.settings,
                        homeAtmosphere: previousAtmosphere,
                    },
                }));
            });
        } finally {
            await screen.unmount();
        }
    });

    it('2. static PetSprite (track=null) mounts 0 Reanimated sharedValues, 0 derivedValues, and 0 hostViewed listeners', async () => {
        const { PetSprite } = await import('@/components/pets/render/PetSprite.native');
        const frame = { row: 1, frame: 0, cellWidth: 192, cellHeight: 208, state: 'idle' as const };
        const screen = await renderScreen(
            <>
                {Array.from({ length: 9 }, (_, index) => (
                    <PetSprite
                        key={index}
                        testID={`pet-cell-${index}`}
                        frame={frame}
                        spriteVersionNumber={2}
                        spritesheetSource="milo.webp"
                    />
                ))}
            </>,
        );
        try {
            expect(probes.sharedValues).toBe(0);
            expect(probes.derivedValues).toBe(0);
            expect(probes.hostActivelyViewedEffects).toBe(0);
        } finally {
            await screen.unmount();
        }

        // Tracked PetSprite still mounts its UI-thread animation hooks.
        const trackedScreen = await renderScreen(
            <PetSprite
                testID="pet-tracked"
                frame={frame}
                spriteVersionNumber={2}
                spritesheetSource="milo.webp"
                track={{
                    cells: [frame],
                    steps: { at: [0], periodMs: 120, iterations: Infinity, phaseOffsetMs: 0 },
                }}
            />,
        );
        try {
            expect(probes.sharedValues).toBe(1);
            expect(probes.derivedValues).toBe(2);
            expect(probes.hostActivelyViewedEffects).toBe(1);
        } finally {
            await trackedScreen.unmount();
        }
    });

    it('3. 60fps glyphPainter caches unchanged disc SkPath & SkRects, and momentPaint skips unused glyph/metrics work on left/alphabetic text', async () => {
        const { createNativeGlyphPainter, warmNativeGlyphAtlas } = await import(
            '@/components/atmosphere/glyph/glyphPainter.native'
        );
        const scene = createLoadingMarkScene();
        const view = { w: loadingMarkSize, h: loadingMarkSize };
        const firstFrame = glyphFrame({ view, dpr: 2, theme: 'dark', layers: scene(0) }, { time: 0 });
        const painter = createNativeGlyphPainter(firstFrame.grid, 2, await warmNativeGlyphAtlas(firstFrame.grid, 2));
        try {
            painter.reserveSpriteBatch(view.w, view.h);
            // Warm first frame.
            painter.paint(firstFrame).dispose();
            const buildsAfterFirst = probes.pathBuilds;
            const rectsAfterFirst = probes.xywhRects;

            // Paint 9 more frames with identical disc & mask dimensions.
            for (let i = 0; i < 9; i += 1) {
                painter.paint(firstFrame).dispose();
            }
            expect(probes.pathBuilds - buildsAfterFirst).toBe(0);
            expect(probes.xywhRects - rectsAfterFirst).toBe(0);
        } finally {
            painter.dispose();
        }

        const { paintNativeMomentCommands } = await import('@/components/atmosphere/momentPaint.native');
        const commands: MomentVectorCommand[] = [
            ['set', 'font', '400 12px InterLab'],
            ['set', 'textAlign', 'left'] as unknown as MomentVectorCommand,
            ['set', 'textBaseline', 'alphabetic'] as unknown as MomentVectorCommand,
            ['set', 'fillStyle', '#112233'],
        ];
        for (let i = 0; i < 20; i += 1) {
            commands.push(['fillText', `label-${i}`, i * 10, 20]);
        }
        const noopCanvas = {
            save() {},
            restore() {},
            translate() {},
            scale() {},
            drawPath() {},
            drawRect() {},
            drawText() {},
            drawImageRect() {},
        };
        const env = { w: 200, h: 100, dpr: 2, mono: {}, monoStrong: {}, sans: {}, sansMedium: {}, sansStrong: {} };
        paintNativeMomentCommands(
            noopCanvas as unknown as Parameters<typeof paintNativeMomentCommands>[0],
            commands,
            env as unknown as Parameters<typeof paintNativeMomentCommands>[2],
        );
        expect(probes.glyphIdCalls).toBe(0);
        expect(probes.glyphWidthCalls).toBe(0);
        expect(probes.fontMetricsCalls).toBe(0);
        // Repeated '#112233' across 20 commands should resolve through the frame color cache once.
        expect(probes.skiaColorCalls).toBe(1);
    });

    it('4. BackdropCanvas keeps ExpoImage source/style/onLoad stable across 60fps transition frames, and HostedArtifactFrame keeps onMessage stable across re-renders', async () => {
        vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
        });
        const { BackdropCanvas } = await import('@/components/atmosphere/BackdropCanvas.native');
        const { atmosphereResettleFact } = await import('@/components/atmosphere/atmosphereStage');
        const oldSource = { localId: 'old', kind: 'builtin' as const, data: 'cached', size: 1, createdAtMs: 1 };
        const nextSource = { localId: 'next', kind: 'builtin' as const, data: 'cached', size: 1, createdAtMs: 1 };
        const baseProps = {
            size: { width: 8, height: 4 },
            look: 'original' as const,
            page: [245, 245, 245] as const,
            theme: 'light' as const,
            dpr: 1,
        };
        const screen = await renderScreen(<BackdropCanvas {...baseProps} source={oldSource} />);
        try {
            atmosphereResettleFact.announce('next', false);
            await screen.update(<BackdropCanvas {...baseProps} source={nextSource} />);
            for (let i = 0; i < 2; i += 1) {
                await act(async () => {
                    vi.advanceTimersByTime(16);
                });
            }
            probes.expoImageSources.length = 0;
            probes.expoImageOnLoads.length = 0;
            probes.expoImageStyles.length = 0;

            for (let i = 0; i < 6; i += 1) {
                await act(async () => {
                    vi.advanceTimersByTime(16);
                });
            }
            expect(probes.backdropFrameCount).toBeGreaterThanOrEqual(4);
            expect(probes.expoImageSources.length).toBeGreaterThanOrEqual(4);
            expect(new Set(probes.expoImageSources).size).toBe(1);
            expect(new Set(probes.expoImageOnLoads).size).toBe(1);
            expect(new Set(probes.expoImageStyles).size).toBe(1);
        } finally {
            atmosphereResettleFact.clear();
            await screen.unmount();
            vi.useRealTimers();
        }

        const { HostedInlineDocumentFrame } = await import('@/components/plugins/hostedWeb/HostedArtifactFrame.native');
        const { Platform } = await import('react-native');
        const originalPlatformOs = Platform.OS;
        Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
        const { artifactHtmlBundleFromBodyV1 } = await import('@happier-dev/protocol/artifacts/artifactHtmlV1');
        const { installSignedOutAuthForTest } = await import('@/dev/testkit/fixtures/signedOutAuth');
        const restoreAuth = installSignedOutAuthForTest();
        const bundle = artifactHtmlBundleFromBodyV1('<div>hello</div>');
        const allowedOrigins = Object.freeze(['https://callback.example.test']);
        const bridge = Object.freeze({
            nonce: 'nonce-1',
            capabilities: Object.freeze([]),
            onHostRequest: vi.fn(),
        });
        probes.hostedNativeViewOnMessages.length = 0;
        const frameScreen = await renderScreen(
            <HostedInlineDocumentFrame
                title="Inline 1"
                bundle={bundle}
                bridge={bridge as never}
                allowedNavigationOrigins={allowedOrigins}
                testID="hosted-inline-frame"
            />,
        );
        try {
            await flushHookEffects();
            probes.hostedNativeViewOnMessages.length = 0;
            for (let i = 2; i <= 5; i += 1) {
                await frameScreen.update(
                    <HostedInlineDocumentFrame
                        title={`Inline ${i}`}
                        bundle={bundle}
                        bridge={bridge as never}
                        allowedNavigationOrigins={allowedOrigins}
                        testID="hosted-inline-frame"
                    />,
                );
            }
            expect(probes.hostedNativeViewOnMessages.length).toBeGreaterThanOrEqual(4);
            expect(new Set(probes.hostedNativeViewOnMessages).size).toBe(1);
        } finally {
            await frameScreen.unmount();
            Object.defineProperty(Platform, 'OS', { value: originalPlatformOs, configurable: true });
            restoreAuth();
        }
    });

    it('5. iOS Swift composer and hosted-web-frame enforce zero-scan plain typing, accessibility caching, and batched OnViewDidUpdateProps', () => {
        const composerSwift = readFileSync(
            join(process.cwd(), 'modules/happier-composer-input/ios/HappierComposerInputTextView.swift'),
            'utf8',
        );
        expect(composerSwift).toContain('mayContainReferenceAttachments');
        expect(composerSwift).toContain('if !mayContainReferenceAttachments { return [] }');
        expect(composerSwift).toContain('references.isEmpty && nextReferences.isEmpty');
        expect(composerSwift).toContain('ReferenceAccessibilitySignature');

        const hostedModuleSwift = readFileSync(
            join(process.cwd(), 'modules/happier-hosted-web-frame/ios/HappierHostedWebFrameModule.swift'),
            'utf8',
        );
        const hostedViewSwift = readFileSync(
            join(process.cwd(), 'modules/happier-hosted-web-frame/ios/HostedWebArtifactView.swift'),
            'utf8',
        );
        expect(hostedModuleSwift).toContain('OnViewDidUpdateProps');
        expect(hostedModuleSwift).toContain('view.commitProps()');
        expect(hostedViewSwift).toContain('func commitProps()');
        expect(hostedViewSwift).toContain('lastAllowedNavigationOriginStrings');
    });

    it('6. Android Kotlin composer and hosted-web-frame eliminate multi-map event copies, guard View setters, and batch OnViewDidUpdateProps', () => {
        const composerViewKt = readFileSync(
            join(process.cwd(), 'modules/happier-composer-input/android/src/main/java/dev/happier/composerinput/HappierComposerInputView.kt'),
            'utf8',
        );
        const composerModuleKt = readFileSync(
            join(process.cwd(), 'modules/happier-composer-input/android/src/main/java/dev/happier/composerinput/HappierComposerInputModule.kt'),
            'utf8',
        );
        expect(composerViewKt).not.toContain('+ caretPayload()');
        expect(composerViewKt).toContain('putCaret(');
        expect(composerViewKt).toContain('if (editable == enabled) return');
        expect(composerViewKt).toContain('if (editor.imeOptions != nextImeOptions)');
        expect(composerModuleKt).toContain('if (view.editor.minHeight != nextMinHeight)');
        expect(composerModuleKt).toContain('if (view.editor.maxHeight != nextMaxHeight)');
        expect(composerModuleKt).toContain('if (view.editor.hint != value)');

        const hostedModuleKt = readFileSync(
            join(process.cwd(), 'modules/happier-hosted-web-frame/android/src/main/java/dev/happier/hostedwebframe/HappierHostedWebFrameModule.kt'),
            'utf8',
        );
        const hostedViewKt = readFileSync(
            join(process.cwd(), 'modules/happier-hosted-web-frame/android/src/main/java/dev/happier/hostedwebframe/HostedWebArtifactView.kt'),
            'utf8',
        );
        expect(hostedModuleKt).toContain('OnViewDidUpdateProps');
        expect(hostedModuleKt).toContain('view.commitProps()');
        expect(hostedViewKt).toContain('fun commitProps()');
        expect(hostedViewKt).toContain('lastAllowedNavigationOriginStrings');
        expect(hostedViewKt).toContain('uri.scheme.equals(scheme, ignoreCase = true)');
        expect(hostedViewKt).toContain('REJECTION_HEADERS');
    });
});
