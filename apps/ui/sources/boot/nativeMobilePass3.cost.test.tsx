import { resolve } from 'node:path';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OPAQUE_MODULE, UI_PACKAGE_ROOT, evaluateMetroModule, transformLikeMetro } from '@/dev/testkit/performance/metroModuleEvaluation';

const bridgeCounts = vi.hoisted(() => ({
    runOnJS: 0,
    scheduleOnRN: 0,
    focusedHandler: {} as { onSelectionChange?: (e: unknown) => void },
    reactions: [] as Array<{ prepare: () => unknown; react: (next: unknown, prev: unknown) => void; prev: unknown }>,
}));

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock() as Record<string, unknown>;
    const origRunOnJS = base.runOnJS as <T extends (...args: never[]) => unknown>(fn: T) => T;
    return {
        ...base,
        default: (base as { default?: unknown }).default,
        runOnJS: <T extends (...args: never[]) => unknown>(fn: T): T => ((...args: Parameters<T>) => {
            bridgeCounts.runOnJS += 1;
            return origRunOnJS(fn)(...args);
        }) as T,
        useAnimatedReaction: (prepare: () => unknown, react: (next: unknown, prev: unknown) => void) => {
            const entryRef = React.useRef<{ prepare: () => unknown; react: (next: unknown, prev: unknown) => void; prev: unknown } | null>(null);
            if (!entryRef.current) {
                const initial = prepare();
                entryRef.current = { prepare, react, prev: initial };
                bridgeCounts.reactions.push(entryRef.current);
                react(initial, null);
            } else {
                entryRef.current.prepare = prepare;
                entryRef.current.react = react;
            }
        },
    };
});

vi.mock('react-native-worklets', () => ({
    scheduleOnRN: <T extends (...args: never[]) => unknown>(fn: T, ...args: Parameters<T>) => {
        bridgeCounts.scheduleOnRN += 1;
        return fn(...args);
    },
}));

vi.mock('react-native-keyboard-controller', () => ({
    useFocusedInputHandler: vi.fn((handlers: { onSelectionChange?: (e: unknown) => void }) => {
        bridgeCounts.focusedHandler = handlers;
    }),
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    KeyboardProvider: ({ children }: { children: unknown }) => children,
    useKeyboardState: () => ({ height: 0, isVisible: false, progress: 0 }),
}));

import { GestureDetector } from 'react-native-gesture-handler';
import { Text } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { useCompanionNativePanGesture } from '@/components/companion/interaction/useCompanionNativePanGesture';
import { PET_COMPANION_RELEASE_MOTION } from '@/components/pets/interaction/petPointerDragBindings';
import { resolvePetNativeDragAnimationState } from '@/components/pets/interaction/resolvePetDragAnimationState';
import { ScrubLens } from '@/components/settings/usage/UsageScrubLens';
import { EntityFlatReorderList, EntityFlatReorderRow, type EntityFlatReorderBinding } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { EntityDragGripTrigger } from '@/components/ui/treeDragDrop/ui/EntityReleasePreview';
import { useTextInputCaretRect } from '@/hooks/ui/textInputCaretRect/useTextInputCaretRect.native';

const COLD_OPEN_DEFERRED_ROUTES = [
    'sources/app/(app)/dev/approval-checks.tsx',
    'sources/app/(app)/dev/contextual-review.tsx',
    'sources/app/(app)/dev/device-info.tsx',
    'sources/app/(app)/dev/expo-constants.tsx',
    'sources/app/(app)/dev/inverted-list.tsx',
    'sources/app/(app)/settings/appearance.tsx',
    'sources/app/(app)/settings/language.tsx',
    'sources/app/(app)/settings/actions/profiles/[profileId]/index.tsx',
    'sources/app/(app)/settings/actions/profiles/[profileId]/[actionId].tsx',
    'sources/app/(app)/workflows/new.tsx',
] as const;

const ALLOWED_COLD_OPEN_MODULES = new Set([
    'react',
    'react-native',
    'react-native-unistyles',
    'react/jsx-runtime',
]);

function collectMetroEagerRequires(relPathFromUi: string, platform: 'ios' | 'android'): string[] {
    const file = resolve(UI_PACKAGE_ROOT, relPathFromUi);
    const code = transformLikeMetro(file, platform);
    const loaded: string[] = [];
    evaluateMetroModule(code, (specifier) => {
        loaded.push(specifier);
        if (specifier === 'react-native') {
            return {
                Platform: { OS: platform, select: (obj: Record<string, unknown>) => obj[platform] ?? obj.default },
                StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1, flatten: (s: unknown) => s, absoluteFillObject: {} },
                Dimensions: { get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }) },
                PixelRatio: { get: () => 3, roundToNearestPixel: (n: number) => n },
                NativeModules: {},
                TurboModuleRegistry: { get: () => null, getEnforcing: () => OPAQUE_MODULE },
            };
        }
        return OPAQUE_MODULE;
    });
    return loaded.filter((spec) => !ALLOWED_COLD_OPEN_MODULES.has(spec));
}

describe('W28-I Native Mobile Pass 3 — Cold-Open Deferral & 120fps Gesture/Scroll Bridge Contracts', () => {
    beforeEach(() => {
        standardCleanup();
        bridgeCounts.runOnJS = 0;
        bridgeCounts.scheduleOnRN = 0;
        bridgeCounts.focusedHandler = {};
        bridgeCounts.reactions.length = 0;
    });

    it('defers all 10 remaining clean dev/settings/workflow routes so Expo Router _ctx evaluates 0 non-core modules on iOS & Android cold open', () => {
        for (const platform of ['ios', 'android'] as const) {
            const eagerByRoute: Record<string, string[]> = {};
            let totalEager = 0;
            for (const routeFile of COLD_OPEN_DEFERRED_ROUTES) {
                const eager = collectMetroEagerRequires(routeFile, platform);
                if (eager.length > 0) {
                    eagerByRoute[routeFile] = eager;
                    totalEager += eager.length;
                }
            }
            expect(
                totalEager,
                `${platform} cold open eagerly evaluated ${totalEager} modules: ${JSON.stringify(eagerByRoute)}`,
            ).toBe(0);
        }
    });

    it('keeps EntityFlatReorderList idle 60fps scrolling at 0 scheduleOnRN bridge crossings', async () => {
        const items = [
            { id: 'a', title: 'Alpha' },
            { id: 'b', title: 'Beta' },
        ] as const;
        const binding: EntityFlatReorderBinding = {
            scope: { serverId: 's1', accountId: 'a1' },
            kind: 'todo',
            items,
            getItem: (id) => ({ kind: 'todo', scope: { serverId: 's1', accountId: 'a1' }, todoId: id }),
            getSourceId: (item) => (item.kind === 'todo' ? item.todoId : null),
            resolve: () => ({ status: 'refused', reason: { code: 'no_change', message: 'no change' } }),
            execute: async () => ({ status: 'applied' }),
        };

        let scrollMetricsRef: { offsetY: { value: number }; contentHeight: { value: number } } | null = null;
        function Harness() {
            const offsetY = useSharedValue(0);
            const contentHeight = useSharedValue(1000);
            const scrollMetrics = React.useMemo(() => ({ offsetY, contentHeight }), [offsetY, contentHeight]);
            scrollMetricsRef = scrollMetrics;
            return (
                <EntityFlatReorderList alwaysOrganizing binding={binding} testID="flat-idle-scroll" scrollMetrics={scrollMetrics}>
                    {items.map((item) => (
                        <EntityFlatReorderRow key={item.id} id={item.id}>
                            <Text>{item.title}</Text>
                        </EntityFlatReorderRow>
                    ))}
                </EntityFlatReorderList>
            );
        }

        const tickReactions = () => {
            for (const reaction of bridgeCounts.reactions) {
                const next = reaction.prepare();
                const prev = reaction.prev;
                reaction.prev = next;
                reaction.react(next, prev);
            }
        };

        const screen = await renderScreen(<Harness />);
        bridgeCounts.scheduleOnRN = 0;

        await act(async () => {
            for (let frame = 1; frame <= 60; frame += 1) {
                scrollMetricsRef!.offsetY.value = frame * 12;
                tickReactions();
            }
        });

        expect(bridgeCounts.scheduleOnRN).toBe(0);

        // Active carry still propagates scroll updates across the bridge to refresh drop geometry.
        const grip = screen.root.findAllByType(EntityDragGripTrigger)[0]!;
        await act(async () => {
            grip.props.onKeyDown?.({ key: ' ', preventDefault() {}, stopPropagation() {} });
            tickReactions();
            scrollMetricsRef!.offsetY.value = 900;
            tickReactions();
            grip.props.onKeyDown?.({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
        });
        expect(bridgeCounts.scheduleOnRN).toBeGreaterThanOrEqual(1);
        await screen.unmount();
    });

    it('keeps useCompanionNativePanGesture gesture identity stable across rerenders and bounds drag-state runOnJS crossings to transitions only', async () => {
        const bounds = { minX: 12, maxX: 282, minY: 71, maxY: 394 } as const;
        const initialPoint = { x: 120, y: 200 } as const;
        const noDragRegions: readonly never[] = [];
        const onDragStateChange = vi.fn();

        const hook = await renderHook(
            (tick: number) => useCompanionNativePanGesture({
                bounds,
                initialPoint,
                noDragRegions,
                releaseMotion: PET_COMPANION_RELEASE_MOTION,
                positionPublication: 'release',
                resolveDragState: resolvePetNativeDragAnimationState,
                onDragStateChange: (state) => {
                    void tick;
                    onDragStateChange(state);
                },
            }),
            { initialProps: 0 },
        );

        const initialGesture = hook.getCurrent().gesture;
        await hook.rerender(1);
        expect(Object.is(hook.getCurrent().gesture, initialGesture)).toBe(true);

        const gesture = hook.getCurrent().gesture as unknown as {
            __handlers: Record<string, (...args: unknown[]) => void>;
        };

        // Tap without dragging must not cross runOnJS for publishDragState(null)
        bridgeCounts.runOnJS = 0;
        await act(async () => {
            gesture.__handlers.onBegin?.({ absoluteX: 120, absoluteY: 200 });
            gesture.__handlers.onFinalize?.({}, false);
        });
        expect(bridgeCounts.runOnJS).toBe(0);

        // 60 frames dragging left + 20 frames dragging right -> only 2 drag-state transitions + 1 finalize reset
        bridgeCounts.runOnJS = 0;
        onDragStateChange.mockClear();
        await act(async () => {
            gesture.__handlers.onBegin?.({ absoluteX: 120, absoluteY: 200 });
            for (let i = 1; i <= 60; i += 1) {
                gesture.__handlers.onUpdate?.({ translationX: -20 - i, translationY: 0, absoluteX: 100 - i, absoluteY: 200 });
            }
            for (let i = 1; i <= 20; i += 1) {
                gesture.__handlers.onUpdate?.({ translationX: 20 + i, translationY: 0, absoluteX: 140 + i, absoluteY: 200 });
            }
            gesture.__handlers.onFinalize?.({}, false);
        });

        expect(onDragStateChange.mock.calls.map(([s]) => s)).toEqual(['running-left', 'running-right', null]);
        // Only the 2 drag-state transitions + 1 finalize reset (plus settleRelease's release publish calls, <= 7 total, nowhere near 80+)
        expect(bridgeCounts.runOnJS).toBeLessThanOrEqual(7);
        await hook.unmount();
    });

    it('resolves UsageScrubLens buckets on the UI thread so 40 frames across 2 buckets cross runOnJS only twice', async () => {
        const screen = await renderScreen(
            <ScrubLens
                layout={{ leadingPx: 0, cellPx: 40, gapPx: 0, count: 4 }}
                accentColor="#123456"
                resolveContent={(index) => ({
                    id: `b-${index}`,
                    title: `Bucket ${index}`,
                    rows: [{ label: 'Tokens', value: String(index * 10) }],
                })}
            />,
        );

        const detector = screen.findByType(GestureDetector);
        type MockGestureNode = {
            __handlers?: Record<string, (e: unknown) => void>;
            gestures?: ReadonlyArray<MockGestureNode>;
        };
        const panHandlers = (detector.props.gesture as MockGestureNode).gestures?.[1]?.gestures?.[0]?.__handlers;
        if (!panHandlers) {
            throw new Error('Expected UsageScrubLens pan gesture node with handlers');
        }

        bridgeCounts.runOnJS = 0;
        await act(async () => {
            panHandlers.onStart?.({ x: 5 });
            for (let x = 6; x < 26; x += 1) {
                panHandlers.onUpdate?.({ x });
            }
            for (let x = 45; x < 65; x += 1) {
                panHandlers.onUpdate?.({ x });
            }
        });

        expect(bridgeCounts.runOnJS).toBe(2);
        await screen.unmount();
    });

    it('deduplicates unchanged native caret rects in useTextInputCaretRect to avoid redundant renders', async () => {
        const inputRef = {
            current: {
                measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => cb(100, 200, 300, 100),
                getReactNodeTag: () => 42,
            },
        };
        let renderCount = 0;
        const hook = await renderHook(() => {
            renderCount += 1;
            return useTextInputCaretRect({ inputRef, enabled: true });
        });

        const baseRenders = renderCount;
        for (let i = 0; i < 10; i += 1) {
            await act(async () => {
                bridgeCounts.focusedHandler.onSelectionChange?.({
                    target: 42,
                    selection: {
                        start: { x: 50, y: 10, position: 5 },
                        end: { x: 50, y: 10, position: 5 },
                    },
                });
            });
        }

        expect(hook.getCurrent()).toEqual({ left: 150, top: 210, height: 16 });
        expect(renderCount - baseRenders).toBe(1);
        await hook.unmount();
    });
});
