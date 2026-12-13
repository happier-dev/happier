// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { View } from 'react-native';
import { buildWorkBoardItemKeyV1, createWorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { WorkBoardActionInputSchemasV1 } from '@happier-dev/protocol/boards/actionsV1';
import { WidgetInstanceActionInputSchemasV1 } from '@happier-dev/protocol/widgets';
import { HappierRowOperationContext } from '@happier-dev/plugin-ui/presentation';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createEntityDragDropRuntime, type EntityDragDropRuntime } from '@/components/ui/treeDragDrop';
import type { TestGestureChain } from '@/dev/testkit/mocks/gestureHandler';

const motion = vi.hoisted(() => ({ settles: [] as number[] }));
const pluginUiSpy = vi.hoisted(() => ({ chooserCalls: 0 }));

vi.mock('react-native-reanimated', async () => {
    const mock = (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock();
    return {
        ...mock,
        useAnimatedStyle: (read: () => { transform: unknown }) => ({ get transform() { return read().transform; } }),
        withSpring: (value: number) => { motion.settles.push(value); return value; },
    };
});

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 640, maxWidth: 360, placement: 'bottom' }));
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 640, maxWidth: 360, placement: 'bottom' }));
vi.mock('@/components/ui/overlays/FloatingOverlay', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    FloatingOverlay: (props: React.PropsWithChildren) => React.createElement(React.Fragment, null, props.children),
}));
vi.mock('@happier-dev/plugin-ui/presentation', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/plugin-ui/presentation')>();
    return {
        ...actual,
        resolveHappierDropChooserSections: (...args: Parameters<typeof actual.resolveHappierDropChooserSections>) => {
            pluginUiSpy.chooserCalls += 1;
            return actual.resolveHappierDropChooserSections(...args);
        },
    };
});

import { BoardCanvas } from './canvas/BoardCanvas';
import { useBoardCanvasEntityDrop } from './canvas/useBoardCanvasEntityDrop';
import { projectBoardMembership } from './model/boardMembership';
import { workBoardDragItem } from './model/workBoardEntityDrop';
import type { WorkBoardEntityBinding } from './model/workBoardEntityBinding';
import type { BoardCard } from './model/boardCards';
import {
    SessionSurfaceEntityDragHandle,
    SessionSurfaceEntityFeedback,
    useSessionSurfaceEntityDrag,
    useSessionSurfaceGeometryRefresh,
    type SessionSurfaceEntityBinding,
} from '@/components/sessions/board/SessionSurfaceEntityDrag';
import {
    PluginEntityDragSourceView,
    PluginEntityDropTargetView,
} from '@/components/plugins/surfaces/entityDragDrop/PluginEntityDragDropView';
import type { PluginEntityDragDropBinding } from '@/components/plugins/surfaces/entityDragDrop/pluginEntityDragDropBinding';

function wrapRuntimeWithCounters(base: EntityDragDropRuntime) {
    let refreshCalls = 0;
    let subscribeCalls = 0;
    let activeSubscribe = 0;
    let subscribePointerCalls = 0;
    let activeSubscribePointer = 0;
    let pointerListenerInvocations = 0;

    const wrapped: EntityDragDropRuntime = {
        ...base,
        refresh: () => {
            refreshCalls += 1;
            base.refresh();
        },
        subscribe: (listener) => {
            subscribeCalls += 1;
            activeSubscribe += 1;
            const unsub = base.subscribe(listener);
            return () => {
                activeSubscribe -= 1;
                unsub();
            };
        },
        // A source's drop-outcome listener registers through its keyed subscription, not the global one.
        subscribeSource: base.subscribeSource && ((sourceId, listener) => {
            subscribeCalls += 1;
            activeSubscribe += 1;
            const unsub = base.subscribeSource!(sourceId, listener);
            return () => {
                activeSubscribe -= 1;
                unsub();
            };
        }),
        subscribePointer: (listener) => {
            subscribePointerCalls += 1;
            activeSubscribePointer += 1;
            const unsub = base.subscribePointer(() => {
                pointerListenerInvocations += 1;
                listener();
            });
            return () => {
                activeSubscribePointer -= 1;
                unsub();
            };
        },
    };

    return {
        runtime: wrapped,
        counts: () => ({
            refreshCalls,
            subscribeCalls,
            activeSubscribe,
            subscribePointerCalls,
            activeSubscribePointer,
            pointerListenerInvocations,
        }),
        resetCounters: () => {
            refreshCalls = 0;
            pointerListenerInvocations = 0;
        },
    };
}

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
    motion.settles = [];
    pluginUiSpy.chooserCalls = 0;
});

describe('W34-M Pass 4: Boards, Entity DnD, and Scroll-Refresh Cost Contracts', () => {
    it('1. useBoardCanvasEntityDrop: 0 layout reads & 0 runtime.refresh on 50 idle scroll events, and caches contentBounds during active pointer carry', async () => {
        const scope = { serverId: 'home-a', accountId: 'acct-a' };
        const ref = { kind: 'machine', qualifiedId: { serverId: 'home-a', id: 'm-1' } } as const;
        const key = buildWorkBoardItemKeyV1(ref);
        const board = {
            ...createWorkBoardV1({ id: 'board-1', name: 'Board' }),
            mode: 'canvas' as const,
            source: { picked: [ref] },
            positionsByItemRef: { [key]: { x: 72, y: 24 } },
        };
        const base = createEntityDragDropRuntime();
        const { runtime, counts, resetCounters } = wrapRuntimeWithCounters(base);
        const binding: WorkBoardEntityBinding = {
            scope,
            runtime,
            isCurrent: () => true,
            getContext: () => ({
                scope,
                board,
                membership: projectBoardMembership(board, { isHomeMounted: () => true, sections: {}, filtered: null }),
                isHomeMounted: () => true,
            }),
            execute: async () => ({ status: 'applied' }),
        };
        runtime.registerSource({
            id: 'card-1',
            scope,
            isCurrent: () => true,
            getItem: () => workBoardDragItem(scope, board.id, ref),
        });
        const measured = { current: new Map([[key, { x: 72, y: 24, width: 408, height: 72 }]]) };
        const hook = await renderHook(() => useBoardCanvasEntityDrop(binding, measured, false));

        let contentBcrCalls = 0;
        let viewportBcrCalls = 0;
        const viewport = document.createElement('div');
        const content = document.createElement('div');
        viewport.getBoundingClientRect = () => { viewportBcrCalls += 1; return new DOMRect(100, 100, 1000, 800); };
        content.getBoundingClientRect = () => { contentBcrCalls += 1; return new DOMRect(100, 100, 1000, 600); };
        act(() => {
            hook.getCurrent().viewportRef(viewport);
            hook.getCurrent().contentRef(content as unknown as View);
        });

        contentBcrCalls = 0;
        viewportBcrCalls = 0;
        resetCounters();

        // 50 idle scroll events across the window must trigger 0 layout reads and 0 runtime.refresh().
        act(() => {
            for (let i = 0; i < 50; i += 1) {
                window.dispatchEvent(new Event('scroll'));
                hook.getCurrent().refresh();
            }
        });
        await act(async () => { await Promise.resolve(); });

        expect(contentBcrCalls).toBe(0);
        expect(viewportBcrCalls).toBe(0);
        expect(counts().refreshCalls).toBe(0);

        // During active pointer carry, 50 pointermove frames calling readCarryPoint reuse cached content bounds (<= 1 read).
        const carry = runtime.begin('card-1', 'pointer');
        expect(carry).not.toBeNull();
        act(() => { hook.getCurrent().setGrab(key, { x: 200, y: 160 }); });
        contentBcrCalls = 0;
        for (let i = 0; i < 50; i += 1) {
            const pt = hook.getCurrent().readCarryPoint(key, { x: 200 + i * 2, y: 160 + i });
            expect(pt).not.toBeNull();
        }
        expect(contentBcrCalls).toBeLessThanOrEqual(1);
        carry?.cancel('test-done');
    });

    it('2. BoardCanvas: 30 cards -> only 1 subscribePointer listener during drag (not 30) and 0 boards.apply Zod parses per pointer frame', async () => {
        const scope = { serverId: 'home-a', accountId: 'acct-a' };
        const cards: BoardCard[] = [];
        const positionsByItemRef: Record<string, { x: number; y: number }> = {};
        for (let i = 0; i < 30; i += 1) {
            const ref = { kind: 'machine', qualifiedId: { serverId: 'home-a', id: `m-${i}` } } as const;
            const key = buildWorkBoardItemKeyV1(ref);
            positionsByItemRef[key] = { x: (i % 3) * 432, y: Math.floor(i / 3) * 120 };
            cards.push({
                key,
                ref,
                picked: true,
                availability: 'ready',
                title: `Machine ${i}`,
                status: { state: 'idle', attentionType: null, bucket: 'idle', tone: 'neutral', word: 'Idle' },
                body: { kind: 'none' },
            });
        }
        const board = {
            ...createWorkBoardV1({ id: 'board-many', name: 'Many' }),
            mode: 'canvas' as const,
            source: { picked: cards.map(c => c.ref) },
            positionsByItemRef,
        };
        const base = createEntityDragDropRuntime();
        const { runtime, counts, resetCounters } = wrapRuntimeWithCounters(base);
        const binding: WorkBoardEntityBinding = {
            scope,
            runtime,
            isCurrent: () => true,
            getContext: () => ({
                scope,
                board,
                membership: projectBoardMembership(board, { isHomeMounted: () => true, sections: {}, filtered: null }),
                isHomeMounted: () => true,
            }),
            execute: async () => ({ status: 'applied' }),
        };

        const screen = await renderScreen(
            <BoardCanvas
                cards={cards}
                positionsByItemRef={positionsByItemRef}
                snap={false}
                binding={binding}
                onOpen={() => {}}
            />,
            {
                createNodeMock: element => ({
                    offsetTop: 0,
                    offsetHeight: 32,
                    getBoundingClientRect: () => {
                        const b = element.type === 'ScrollView'
                            ? { x: 0, y: 0, width: 1600, height: 2400 }
                            : { x: 0, y: 0, width: 1600, height: 2400 };
                        return { ...b, left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height };
                    },
                }),
            },
        );
        await act(async () => {
            screen.findByTestId('board-canvas')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1600, height: 2400 } } });
        });

        // At idle, 0 cards subscribe to pointer frames.
        expect(counts().activeSubscribePointer).toBe(0);
        // Chooser is closed on all 30 cards -> 0 resolveHappierDropChooserSections calls.
        expect(pluginUiSpy.chooserCalls).toBe(0);

        const safeParseSpy = vi.spyOn(WorkBoardActionInputSchemasV1['boards.apply'], 'safeParse');
        const pan = screen.findAllByType('GestureDetector')[0]!.props.gesture as TestGestureChain;
        await act(async () => {
            pan.__handlers.onStart!({ absoluteX: 100, absoluteY: 100 });
        });
        // Only the 1 dragged card subscribes to pointer frames.
        expect(counts().activeSubscribePointer).toBe(1);

        resetCounters();
        safeParseSpy.mockClear();
        await act(async () => {
            for (let i = 1; i <= 40; i += 1) {
                pan.__handlers.onUpdate!({ absoluteX: 100 + i * 2, absoluteY: 100 + i });
            }
        });
        // 40 pointer frames -> at most 40 invocations (1 per frame, not 30 * 40 = 1200) and 0 Zod parses.
        expect(counts().pointerListenerInvocations).toBeLessThanOrEqual(40);
        expect(safeParseSpy).toHaveBeenCalledTimes(0);

        await act(async () => {
            pan.__handlers.onFinalize!();
        });
    });

    it('3. SessionSurfaceEntityDrag: 0 idle scroll layout reads/refreshes, stable drag object identity, 0 closed chooser work, and 0 feedback renders on pointer drags', async () => {
        const scope = { serverId: 'home-a', accountId: 'acct-a' };
        const base = createEntityDragDropRuntime();
        const { runtime, counts, resetCounters } = wrapRuntimeWithCounters(base);

        // Register an unrelated drag source and target on the same runtime.
        runtime.registerSource({
            id: 'other-src',
            scope,
            isCurrent: () => true,
            getItem: () => ({ kind: 'destination', scope, href: '/inbox' }),
        });

        let bcrCalls = 0;
        const fakeNode = {
            getBoundingClientRect: () => {
                bcrCalls += 1;
                return new DOMRect(10, 20, 300, 120);
            },
        };

        const dragRefs: unknown[] = [];
        let feedbackRenders = 0;

        // Provide runtime via useSessionSurfaceEntityDrag? It uses realmRuntime, so test directly on realmRuntime via spy or hook!
        const binding: SessionSurfaceEntityBinding = {
            scope,
            isCurrent: () => true,
            getItem: () => ({ kind: 'home-section', scope, sectionId: 'sec-1' }),
            title: 'Section 1',
            target: {
                acceptedKinds: ['home-section'],
                resolve: () => ({ status: 'refused', reason: { code: 'no-op', message: 'no-op' } }),
                execute: async () => ({ status: 'applied' }),
            },
        };

        const FeedbackCounter = React.memo(function FeedbackCounter() {
            feedbackRenders += 1;
            return (
                <SessionSurfaceEntityFeedback
                    kind="home-section"
                    scope={scope}
                    address={null}
                    testID="fb-1"
                />
            );
        });

        function Harness({ tick }: { tick: number }) {
            void tick;
            const drag = useSessionSurfaceEntityDrag(binding);
            dragRefs.push(drag);
            useSessionSurfaceGeometryRefresh(drag.refresh);
            React.useEffect(() => {
                drag.ref(fakeNode as never);
            }, [drag]);
            return (
                <>
                    <SessionSurfaceEntityDragHandle drag={drag} title="Section 1" testID="grip-1" />
                    <FeedbackCounter />
                </>
            );
        }

        const screen = await renderScreen(<Harness tick={0} />);
        const realm = (dragRefs[0] as { runtime: EntityDragDropRuntime }).runtime;
        const realmRefreshSpy = vi.spyOn(realm, 'refresh');

        bcrCalls = 0;
        pluginUiSpy.chooserCalls = 0;

        // 50 idle window scroll events -> 0 getBoundingClientRect() and 0 runtime.refresh()!
        act(() => {
            for (let i = 0; i < 50; i += 1) {
                window.dispatchEvent(new Event('scroll'));
            }
        });
        await act(async () => { await Promise.resolve(); });
        expect(bcrCalls).toBe(0);
        expect(realmRefreshSpy).toHaveBeenCalledTimes(0);

        // Re-render Harness -> drag object identity stays stable & closed chooser does 0 work!
        await screen.update(<Harness tick={1} />);
        expect(dragRefs[dragRefs.length - 1]).toBe(dragRefs[0]);
        expect(pluginUiSpy.chooserCalls).toBe(0);

        // Pointer drag on realm runtime -> SessionSurfaceEntityFeedback triggers 0 renders.
        const unreg = realm.registerSource({
            id: 'realm-other-src',
            scope,
            isCurrent: () => true,
            getItem: () => ({ kind: 'destination', scope, href: '/inbox' }),
        });
        const beforeFbRenders = feedbackRenders;
        const carry = realm.begin('realm-other-src', 'pointer');
        act(() => {
            for (let i = 0; i < 20; i += 1) {
                carry?.move({ x: 50 + i, y: 50 + i });
            }
            carry?.cancel('done');
        });
        expect(feedbackRenders).toBe(beforeFbRenders);
        unreg();
        void runtime;
        void counts;
        void resetCounters;
    });

    it('4. PluginEntityDragDropView: stable rowOperation context identity, 0 closed chooser work, 0 idle onLayout reads, and 0 outcome subscriptions without callback', async () => {
        const scope = { serverId: 'home-a', accountId: 'acct-a' };
        const base = createEntityDragDropRuntime();
        const { runtime, counts } = wrapRuntimeWithCounters(base);
        let bindingRefreshCalls = 0;
        const binding: PluginEntityDragDropBinding = {
            runtime,
            runtimeMountId: (mountId) => mountId,
            refresh: () => { bindingRefreshCalls += 1; },
            refreshMeasurements: async () => {},
            dispose: () => {},
            demandSource: () => () => {},
            demandTarget: () => () => {},
            waitForSourceRegistration: async () => true,
            waitForTargetRegistration: async () => true,
            prepareSource: ({ mountId, sourceId }) => ({
                id: `${sourceId}:${mountId}`,
                describe: () => ({ title: 'Row 1' }),
                register: () => ({
                    id: `${sourceId}:${mountId}`,
                    isCurrent: () => true,
                    begin: (modality) => runtime.begin(`${sourceId}:${mountId}`, modality),
                    dispose: () => {},
                }),
            }),
            mountSource: () => null,
            prepareTarget: ({ mountId, targetId }) => ({
                id: `${targetId}:${mountId}`,
                register: () => ({
                    id: `${targetId}:${mountId}`,
                    isCurrent: () => true,
                    dispose: () => {},
                }),
            }),
            mountTarget: () => null,
        };

        const seenRowOps = new Set<unknown>();
        let consumerRenders = 0;
        const ContextConsumer = React.memo(function ContextConsumer() {
            const op = React.useContext(HappierRowOperationContext);
            seenRowOps.add(op);
            consumerRenders += 1;
            return null;
        });

        let targetBcrCalls = 0;
        const targetRefObj = {
            getBoundingClientRect: () => {
                targetBcrCalls += 1;
                return new DOMRect(0, 0, 200, 100);
            },
        };
        const refArg = { id: 'item-1' };

        const screen = await renderScreen(
            <PluginEntityDropTargetView binding={binding} targetId="drop-1" testID="drop-1">
                <PluginEntityDragSourceView binding={binding} sourceId="src-1" reference={refArg} testID="src-1">
                    <ContextConsumer />
                </PluginEntityDragSourceView>
            </PluginEntityDropTargetView>,
            { createNodeMock: () => targetRefObj },
        );

        const subsWithoutCallback = counts().activeSubscribe;
        pluginUiSpy.chooserCalls = 0;
        const rendersAfterMount = consumerRenders;

        // 10 parent re-renders with identical reference -> ContextConsumer renders 0 extra times & 1 stable rowOperation object!
        for (let i = 0; i < 10; i += 1) {
            await screen.update(
                <PluginEntityDropTargetView binding={binding} targetId="drop-1" testID="drop-1">
                    <PluginEntityDragSourceView binding={binding} sourceId="src-1" reference={refArg} testID="src-1">
                        <ContextConsumer />
                    </PluginEntityDragSourceView>
                </PluginEntityDropTargetView>,
            );
        }
        expect(seenRowOps.size).toBe(1);
        expect(consumerRenders).toBe(rendersAfterMount);
        expect(pluginUiSpy.chooserCalls).toBe(0);

        // Idle onLayout on web target -> 0 getBoundingClientRect() and 0 binding.refresh() calls!
        targetBcrCalls = 0;
        bindingRefreshCalls = 0;
        const targetView = screen.findByTestId('drop-1')!;
        await act(async () => {
            for (let i = 0; i < 20; i += 1) {
                targetView.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 200, height: 100 } } });
            }
            await Promise.resolve();
        });
        expect(targetBcrCalls).toBe(0);
        expect(bindingRefreshCalls).toBe(0);

        // Mounting with onDropOutcome adds 1 subscribe listener; without it, that listener was not registered.
        await screen.update(
            <PluginEntityDropTargetView binding={binding} targetId="drop-1" testID="drop-1">
                <PluginEntityDragSourceView
                    binding={binding}
                    sourceId="src-1"
                    reference={refArg}
                    testID="src-1"
                    onDropOutcome={() => {}}
                >
                    <ContextConsumer />
                </PluginEntityDragSourceView>
            </PluginEntityDropTargetView>,
        );
        expect(counts().activeSubscribe).toBe(subsWithoutCallback + 1);
        void WidgetInstanceActionInputSchemasV1;
    });
});
