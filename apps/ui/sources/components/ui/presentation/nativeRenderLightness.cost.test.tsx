import * as React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const legendListRenderSpies = vi.hoisted(() => ({
    renderCount: 0,
    capturedProps: [] as Array<Record<string, unknown>>,
    skiaCanvasRenderCount: 0,
}));

vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@legendapp/list/react-native')>();
    return {
        ...actual,
        LegendList: React.forwardRef(function MockLegendList(props: Record<string, unknown>, _ref: React.Ref<unknown>) {
            legendListRenderSpies.renderCount += 1;
            legendListRenderSpies.capturedProps.push(props);
            return React.createElement('LegendList', props);
        }),
    };
});

vi.mock('react-native-reanimated', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native-reanimated')>();
    return {
        ...actual,
        cancelAnimation: vi.fn(),
        useAnimatedStyle: (factory: () => Record<string, unknown>) => factory(),
        useDerivedValue: (factory: () => unknown) => ({ value: factory(), get: factory }),
        useSharedValue: <T,>(initial: T) => ({ value: initial, get: () => initial, set: () => undefined }),
    };
});

vi.mock('@shopify/react-native-skia', () => ({
    Canvas: (props: Record<string, unknown>) => {
        legendListRenderSpies.skiaCanvasRenderCount += 1;
        return React.createElement('SkiaCanvas', props, props.children as React.ReactNode);
    },
    ColorMatrix: (props: Record<string, unknown>) => React.createElement('SkiaColorMatrix', props),
    FilterMode: { Linear: 1 },
    Image: (props: Record<string, unknown>) => React.createElement('SkiaImage', props),
    MipmapMode: { Linear: 1 },
    useImage: () => ({ width: () => 64, height: () => 64 }),
}));

vi.mock('@/components/sessions/bots/face/botFaceSteps', () => ({
    startBotFaceSteps: vi.fn(),
}));

vi.mock('@/utils/runtime/useHostActivelyViewed', () => ({
    useHostActivelyViewedEffect: () => undefined,
}));

import { Platform } from 'react-native';

import {
    createRetainedPresentationSlotsStore,
    RetainedPresentationSlotBinder,
    RetainedPresentationSlotsProvider,
} from './retainedPresentationSlots';
import { LegendListBackend } from '@/components/ui/lists/virtualized/backends/legendListBackend';
import { legendListRenderer } from '@/components/sessions/transcript/viewport/shell/renderer/legendListRenderer';
import { resolveMainTranscriptListShellFrame } from '@/components/sessions/transcript/viewport/shell/transcriptListShellCapabilities';
import { createWebDomScrollObservation } from '@/components/sessions/transcript/viewport/driver/webDomObservation';
import { PetSprite } from '@/components/pets/render/PetSprite.native';
import type { ResolvedPetAnimationFrame } from '@/components/pets/contract/resolvePetAnimationFrame';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('native render lightness & allocation cost contracts (W25-C)', () => {
    const originalOS = Platform.OS;

    beforeEach(() => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        legendListRenderSpies.renderCount = 0;
        legendListRenderSpies.capturedProps.length = 0;
        legendListRenderSpies.skiaCanvasRenderCount = 0;
    });

    afterEach(() => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
        vi.restoreAllMocks();
    });

    it('fires 0 native measureInWindow calls on RetainedPresentationPortalHost across N root re-renders when no portal slot is mounted, and still measures when a slot mounts', async () => {
        const store = createRetainedPresentationSlotsStore();
        const measureOriginSpy = vi.fn((cb: (x: number, y: number, w: number, h: number) => void) => cb(0, 0, 390, 844));
        let root!: ReactTestRenderer;

        const renderTree = (tick: number, withSlot: boolean) => (
            <RetainedPresentationSlotsProvider store={store}>
                <React.Fragment key="content">
                    {withSlot ? (
                        <RetainedPresentationSlotBinder slotId="browser-1" enabled visible>
                            <React.Fragment />
                        </RetainedPresentationSlotBinder>
                    ) : null}
                    {tick}
                </React.Fragment>
            </RetainedPresentationSlotsProvider>
        );

        await act(async () => {
            root = create(renderTree(0, false), {
                createNodeMock: (element) => {
                    if ((element.props as { testID?: unknown } | undefined)?.testID === 'browser-presentation-portal-host') {
                        return { measureInWindow: measureOriginSpy };
                    }
                    return { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => cb(12, 24, 300, 400) };
                },
            });
        });

        expect(measureOriginSpy).toHaveBeenCalledTimes(0);

        for (let tick = 1; tick <= 5; tick += 1) {
            await act(async () => {
                root.update(renderTree(tick, false));
            });
        }

        // Empty portal host must not call native UIManager.measureInWindow on unrelated root re-renders.
        expect(measureOriginSpy).toHaveBeenCalledTimes(0);

        // When a real portal slot mounts, the host measures its origin so window offsets stay accurate.
        await act(async () => {
            root.update(renderTree(6, true));
        });
        expect(measureOriginSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

        await act(async () => {
            root.unmount();
        });
    });

    it('reuses LegendList element and stabilizes keyExtractor/renderItem/maintainScrollAtEnd across content-free parent commits in LegendListTranscriptRenderer', async () => {
        const Renderer = legendListRenderer.Component;
        const rows = ['m-1', 'm-2', 'm-3'] as const;
        const frame = resolveMainTranscriptListShellFrame({ platformOS: 'ios', nativeID: 'session-perf' });
        const webDomObservation = createWebDomScrollObservation();
        const keyExtractor = (item: string) => item;
        const renderItem = ({ item }: { item: string }) => React.createElement('Row', { key: item }, item);
        const getItemType = () => 'message';
        const getEstimatedItemSize = () => 120;
        const getItemSizeVersion = () => 'v1';

        let bumpParent!: () => void;
        function Harness() {
            const [, setTick] = React.useState(0);
            bumpParent = () => setTick((t) => t + 1);
            return (
                <Renderer
                    data={rows}
                    dataKey="session-perf"
                    frame={frame}
                    webDomObservation={webDomObservation}
                    keyExtractor={keyExtractor}
                    renderItem={renderItem}
                    getItemType={getItemType}
                    getEstimatedItemSize={getEstimatedItemSize}
                    getItemSizeVersion={getItemSizeVersion}
                />
            );
        }

        let root!: ReactTestRenderer;
        await act(async () => {
            root = create(<Harness />);
        });
        const initialRenderCount = legendListRenderSpies.renderCount;
        const initialProps = legendListRenderSpies.capturedProps[legendListRenderSpies.capturedProps.length - 1]!;

        for (let i = 0; i < 4; i += 1) {
            await act(async () => {
                bumpParent();
            });
        }

        // PresentedLegendList's element reuse memo must hit on content-free parent commits (0 extra LegendList renders).
        expect(legendListRenderSpies.renderCount).toBe(initialRenderCount);
        expect(typeof initialProps.keyExtractor).toBe('function');
        expect(typeof initialProps.renderItem).toBe('function');

        await act(async () => {
            root.unmount();
        });
    });

    it('preserves LegendListBackend alwaysRender identity across re-renders when retainedItemKeys is unchanged', async () => {
        const data = [{ id: 'a' }, { id: 'b' }];
        const retainedItemKeys = ['a'] as const;
        const keyExtractor = (item: { id: string }) => item.id;
        const renderItem = ({ item }: { item: { id: string } }) => React.createElement('Row', { key: item.id });

        let root!: ReactTestRenderer;
        await act(async () => {
            root = create(
                <LegendListBackend
                    data={data}
                    keyExtractor={keyExtractor}
                    renderItem={renderItem}
                    retainedItemKeys={retainedItemKeys}
                />,
            );
        });
        const firstAlwaysRender = legendListRenderSpies.capturedProps[0]?.alwaysRender;

        await act(async () => {
            root.update(
                <LegendListBackend
                    data={data}
                    keyExtractor={keyExtractor}
                    renderItem={renderItem}
                    retainedItemKeys={retainedItemKeys}
                />,
            );
        });
        const secondAlwaysRender = legendListRenderSpies.capturedProps[1]?.alwaysRender;

        expect(firstAlwaysRender).toEqual({ keys: ['a'] });
        expect(secondAlwaysRender).toBe(firstAlwaysRender);

        await act(async () => {
            root.unmount();
        });
    });

    it('skips redundant Skia PetSprite.native renders when parent re-renders with identical props', async () => {
        const frame: ResolvedPetAnimationFrame = {
            state: 'idle',
            row: 0,
            frame: 0,
            cellWidth: 64,
            cellHeight: 64,
        };
        let bumpParent!: () => void;

        function Harness() {
            const [, setTick] = React.useState(0);
            bumpParent = () => setTick((t) => t + 1);
            return <PetSprite frame={frame} spritesheetSource={123} scale={1} />;
        }

        let root!: ReactTestRenderer;
        await act(async () => {
            root = create(<Harness />);
        });
        expect(legendListRenderSpies.skiaCanvasRenderCount).toBe(1);

        await act(async () => {
            bumpParent();
            bumpParent();
            bumpParent();
        });
        expect(legendListRenderSpies.skiaCanvasRenderCount).toBe(1);

        await act(async () => {
            root.unmount();
        });
    });
});
