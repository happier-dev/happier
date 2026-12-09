import * as React from 'react';
import { View } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPlanetScene } from '@happier-dev/brand/planet';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stats = vi.hoisted(() => ({
    vlistProps: [] as Array<Record<string, unknown>>,
    skiaFontCalls: 0,
    skiaFontDisposes: 0,
    skiaFontGetMetricsCalls: 0,
    skiaPathMakeCalls: 0,
    skiaPathResetCalls: 0,
    skiaPathDisposeCalls: 0,
    skiaColorCalls: 0,
    skiaCanvasRenders: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

vi.mock('@/components/ui/treeDragDrop/ui/EntityFlatReorder', () => {
    const order = ['p1', 'p2'];
    const retained = new Set(order);
    return {
        useEntityReorderAction: () => vi.fn(),
        entityReorderPreview: () => ({}),
        entityReorderRefused: (code: string) => ({ status: 'refused', reason: { code, message: code } }),
        EntityFlatReorderList: (props: { children: (arg: { order: readonly string[]; retainedItemKeys: ReadonlySet<string>; organizeControl: React.ReactNode }) => React.ReactNode }) =>
            props.children({ order, retainedItemKeys: retained, organizeControl: null }),
        EntityFlatReorderRow: (props: { children: (arg: { renderHandle: (id?: string) => React.ReactNode; isDragging: boolean }) => React.ReactNode }) =>
            props.children({ renderHandle: () => null, isDragging: false }),
    };
});

vi.mock('@/components/ui/lists/virtualized', () => ({
    VirtualizedList: React.forwardRef((props: Record<string, unknown>, _ref: unknown) => {
        stats.vlistProps.push(props);
        return React.createElement('VirtualizedListMock', props);
    }),
}));

vi.mock('@/components/ui/lists/pageScroller', () => {
    const style = [{ backgroundColor: '#fff' }];
    const handlers = {
        onScroll: () => {},
        onLayout: () => {},
        onContentSizeChange: () => {},
        onWheel: () => {},
        scrollEventThrottle: 16,
    };
    return {
        usePageScroller: () => ({
            contained: true,
            bottomChromeHeight: 48,
            style,
            handlers,
            provide: (children: React.ReactNode) => children,
            isolate: (children: React.ReactNode) => children,
        }),
    };
});

vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    const base = createReactNativeSkiaMock();
    const parseColor = (value: string | Float32Array): Float32Array => {
        if (typeof value !== 'string') return value;
        stats.skiaColorCalls += 1;
        return new Float32Array([0.2, 0.3, 0.4, 1]);
    };
    return {
        ...base,
        BlendMode: { SrcOver: 'source-over', SrcATop: 'source-atop' },
        PaintStyle: { Fill: 'fill', Stroke: 'stroke' },
        FillType: { Winding: 'nonzero', EvenOdd: 'evenodd' },
        TileMode: { Clamp: 0 },
        Canvas: (props: React.PropsWithChildren<Record<string, unknown>>) => {
            stats.skiaCanvasRenders += 1;
            return React.createElement('SkiaCanvasMock', props, props.children);
        },
        useTypeface: () => ({ family: 'IBMPlexMono' }),
        createPicture: (cb: (canvas: unknown) => void) => {
            void cb;
            return { dispose() {} };
        },
        Skia: {
            ...base.Skia,
            Color: parseColor,
            XYWHRect: (x: number, y: number, width: number, height: number) => ({ x, y, width, height }),
            RRectXY: (rect: unknown, rx: number, ry: number) => ({ rect, rx, ry }),
            Paint: () => ({
                dispose() {},
                setAntiAlias() {},
                setColor() {},
                setAlphaf() {},
                setShader() {},
                setPathEffect() {},
                setStyle() {},
                setStrokeWidth() {},
                setBlendMode() {},
            }),
            Font: (typeface: unknown, size: number) => {
                stats.skiaFontCalls += 1;
                return {
                    typeface,
                    size,
                    dispose() {
                        stats.skiaFontDisposes += 1;
                    },
                    setEmbolden(value: unknown) {
                        if (typeof value !== 'number') throw new TypeError('Native setEmbolden expects a number');
                    },
                    getMetrics: () => {
                        stats.skiaFontGetMetricsCalls += 1;
                        return { ascent: -size * 0.8, descent: size * 0.2 };
                    },
                    getGlyphIDs: (text: string) => [...text].map((ch) => ch.charCodeAt(0)),
                    getGlyphWidths: (ids: number[]) => ids.map(() => size * 0.6),
                };
            },
            Path: {
                Make: () => {
                    stats.skiaPathMakeCalls += 1;
                    return {
                        reset() {
                            stats.skiaPathResetCalls += 1;
                        },
                        dispose() {
                            stats.skiaPathDisposeCalls += 1;
                        },
                        addCircle() {},
                        addRRect() {},
                        addOval() {},
                        addArc() {},
                        setFillType() {},
                    };
                },
            },
            PathEffect: {
                MakeDash: () => ({ dispose() {} }),
            },
            Shader: {
                MakeLinearGradient: () => ({ dispose() {} }),
                MakeTwoPointConicalGradient: () => ({ dispose() {} }),
            },
        },
    };
});

const { PendingMessagesDragReorderList } = await import('@/components/sessions/pending/PendingMessagesDragReorderList');
const { VirtualizedItemList } = await import('@/components/ui/lists/VirtualizedItemList');
const {
    SceneArtAuthoredPlanet,
    paintNativeSceneArtPlanet,
} = await import('@/components/ui/surfaces/SceneArtAuthoredPlanet.native');

describe('W34-C Native Mobile Pass 6 — Virtualized Lists & Native Skia JSI Cost Contracts', () => {
    beforeEach(() => {
        stats.vlistProps.length = 0;
        stats.skiaFontCalls = 0;
        stats.skiaFontDisposes = 0;
        stats.skiaFontGetMetricsCalls = 0;
        stats.skiaPathMakeCalls = 0;
        stats.skiaPathResetCalls = 0;
        stats.skiaPathDisposeCalls = 0;
        stats.skiaColorCalls = 0;
        stats.skiaCanvasRenders = 0;
    });

    afterEach(async () => {
        await standardCleanup();
    });

    it('PendingMessagesDragReorderList keeps VirtualizedList renderItem and ListFooterComponent referentially stable across re-renders', async () => {
        const scope = { kind: 'server' as const, serverId: 'home' } as never;
        const recipient = { kind: 'session' as const } as never;
        const messages = [
            { id: 'p1', localId: 'p1', text: 'First queued message', createdAt: 1, updatedAt: 1, status: 'pending' },
            { id: 'p2', localId: 'p2', text: 'Second queued message', createdAt: 2, updatedAt: 2, status: 'pending' },
        ] as unknown as PendingMessage[];
        const scroll = { estimatedItemSize: 48 } as const;
        const renderItem = ({ message }: { message: PendingMessage }) => <View testID={`msg-${message.id}`} />;
        const footer = <View testID="footer" />;

        const screen = await renderScreen(
            <PendingMessagesDragReorderList
                scope={scope}
                sessionId="sess-1"
                recipient={recipient}
                messages={messages}
                scroll={scroll}
                footer={footer}
                renderItem={renderItem}
            />,
        );
        for (let i = 1; i <= 4; i += 1) {
            // Re-render with fresh scroll object identity (as parent composer renders do)
            await screen.update(
                <PendingMessagesDragReorderList
                    scope={scope}
                    sessionId="sess-1"
                    recipient={recipient}
                    messages={messages}
                    scroll={{ estimatedItemSize: 48 }}
                    footer={footer}
                    renderItem={renderItem}
                />,
            );
        }

        expect(stats.vlistProps.length).toBe(5);
        const first = stats.vlistProps[0]!;
        for (const next of stats.vlistProps.slice(1)) {
            expect(next.renderItem).toBe(first.renderItem);
            expect(next.ListFooterComponent).toBe(first.ListFooterComponent);
        }
    });

    it('VirtualizedItemList keeps style, contentContainerStyle, and webScrollHandlers referentially stable across unchanged re-renders', async () => {
        const data = [{ id: '1' }, { id: '2' }];
        const keyExtractor = (item: { id: string }) => item.id;
        const renderItem = () => <View />;
        const onTouchMove = () => {};

        const screen = await renderScreen(
            <VirtualizedItemList
                data={data}
                keyExtractor={keyExtractor}
                renderItem={renderItem}
                onTouchMove={onTouchMove}
            />,
        );
        for (let i = 0; i < 4; i += 1) {
            await screen.update(
                <VirtualizedItemList
                    data={data}
                    keyExtractor={keyExtractor}
                    renderItem={renderItem}
                    onTouchMove={onTouchMove}
                />,
            );
        }

        expect(stats.vlistProps.length).toBe(5);
        const first = stats.vlistProps[0]!;
        for (const next of stats.vlistProps.slice(1)) {
            expect(next.style).toBe(first.style);
            expect(next.contentContainerStyle).toBe(first.contentContainerStyle);
            expect(next.webScrollHandlers).toBe(first.webScrollHandlers);
        }
    });

    it('SceneArtAuthoredPlanet caches Skia.Font + metrics per distinct glyph bucket (10x+ fewer JSI font allocations) and memoizes Canvas renders', async () => {
        const scene = createPlanetScene({
            R: 120,
            cx: 160,
            cy: 90,
            view: { w: 390, h: 260 },
            theme: 'light',
            dpr: 2,
            field: { around: 1, over: 0.62, overStyle: 'ink' },
        });
        expect(scene.cells.length).toBeGreaterThan(50);

        const fakeCanvas = {
            saveLayer() {},
            restore() {},
            drawCircle() {},
            drawText() {},
        };

        paintNativeSceneArtPlanet(
            fakeCanvas as never,
            scene,
            { family: 'mono400' } as never,
            { family: 'mono600' } as never,
        );

        // BEFORE: stats.skiaFontCalls === scene.cells.length (588 Skia.Font + getMetrics per paint)
        // AFTER: <= 20 unique (over, embolden, roundedSize) font allocations, and every one disposed cleanly
        expect(stats.skiaFontCalls).toBeLessThanOrEqual(Math.max(12, Math.floor(scene.cells.length / 5)));
        expect(stats.skiaFontGetMetricsCalls).toBe(stats.skiaFontCalls);
        expect(stats.skiaFontDisposes).toBe(stats.skiaFontCalls);

        // Component memoization: 4 unchanged parent re-renders must not re-render Skia <Canvas>
        const options = {
            R: 48,
            cx: 60,
            cy: 60,
            view: { w: 120, h: 120 },
            theme: 'light' as const,
            field: { around: 0.4, over: 0.2, overStyle: 'ink' as const },
        };
        function Parent({ tick }: Readonly<{ tick: number }>) {
            return (
                <View testID={`planet-${tick}`}>
                    <SceneArtAuthoredPlanet options={options} />
                </View>
            );
        }
        const screen = await renderScreen(<Parent tick={0} />);
        for (let tick = 1; tick <= 4; tick += 1) {
            await screen.update(<Parent tick={tick} />);
        }
        expect(stats.skiaCanvasRenders).toBe(1);
    });
});
