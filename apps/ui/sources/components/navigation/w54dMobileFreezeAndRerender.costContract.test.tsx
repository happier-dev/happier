import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { EntityFlatReorderBinding } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';

describe('W54-D Mobile Freeze, Bridge & Re-Render Cost Contracts', () => {
    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        vi.doUnmock('react-native');
        vi.doUnmock('react-native-safe-area-context');
        vi.doUnmock('react-native-gesture-handler');
        vi.doUnmock('@/components/ui/treeDragDrop/registry/measureWindowBounds');
        vi.doUnmock('@/components/sessions/shell/SessionsList');
        vi.doUnmock('@/components/sessions/shell/useSessionListPaneProjection');
        vi.doUnmock('@/components/sessions/shell/search/useSessionListViewFilterController');
        vi.doUnmock('@/components/sessions/shell/sessionListPaneRetention');
        vi.doUnmock('@/components/sessions/keepOrLetGo/leavingSessionsView');
        vi.doUnmock('@/components/sessions/keepOrLetGo/LeavingFoot');
        vi.doUnmock('@/components/navigation/shell/phoneTabNavRow');
        vi.doUnmock('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        vi.resetModules();
    });

    it('keeps native useChromeSafeAreaInsets at 0 Dimensions listeners and 0 rerenders on window dimension churn while preserving same-viewport zero-inset fallback', async () => {
        vi.resetModules();
        const dimensionListeners = new Set<(payload: { window: { width: number; height: number; scale: number; fontScale: number } }) => void>();
        let addListenerCalls = 0;
        let currentWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
        let currentInsets = { top: 47, bottom: 34, left: 0, right: 0 };

        vi.doMock('react-native', async () => {
            const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
            return createReactNativeWebMock({
                Platform: { OS: 'ios' },
                Dimensions: {
                    get: () => currentWindow,
                    addEventListener: (event: string, listener: (payload: { window: typeof currentWindow }) => void) => {
                        if (event === 'change') {
                            addListenerCalls += 1;
                            dimensionListeners.add(listener);
                        }
                        return { remove: () => { dimensionListeners.delete(listener); } };
                    },
                },
            });
        });

        vi.doMock('react-native-safe-area-context', () => ({
            useSafeAreaInsets: () => currentInsets,
            initialWindowMetrics: null,
        }));

        const { useChromeSafeAreaInsets } = await import('@/components/ui/layout/useChromeSafeAreaInsets');

        let leafRenders = 0;
        const latestInsets: Array<{ top: number; bottom: number; left: number; right: number }> = [];
        function SafeAreaConsumer(props: { index: number }) {
            leafRenders += 1;
            latestInsets[props.index] = useChromeSafeAreaInsets();
            return null;
        }

        const screen = await renderScreen(
            <>
                {Array.from({ length: 10 }, (_, index) => (
                    <SafeAreaConsumer key={index} index={index} />
                ))}
            </>,
        );

        expect(latestInsets[0]).toEqual({ top: 47, bottom: 34, left: 0, right: 0 });
        expect(addListenerCalls).toBe(0);

        const rendersAfterMount = leafRenders;
        await act(async () => {
            for (let step = 1; step <= 6; step += 1) {
                currentWindow = { width: 390, height: 844 - step * 40, scale: 3, fontScale: 1 };
                for (const listener of dimensionListeners) {
                    listener({ window: currentWindow });
                }
            }
        });
        expect(leafRenders - rendersAfterMount).toBe(0);

        // Real-change control: same-viewport transient zero-inset frame still reuses cached insets.
        currentWindow = { width: 390, height: 844, scale: 3, fontScale: 1 };
        currentInsets = { top: 0, bottom: 0, left: 0, right: 0 };
        await act(async () => {
            screen.tree.update(
                <>
                    {Array.from({ length: 10 }, (_, index) => (
                        <SafeAreaConsumer key={index} index={index} />
                    ))}
                </>,
            );
        });
        expect(latestInsets[0]).toEqual({ top: 47, bottom: 34, left: 0, right: 0 });
    });

    it('interns resolveSessionListSurfaceOwnership and keeps covered SessionsList mounted with 0 inner list rerenders on background route changes', async () => {
        vi.resetModules();
        const {
            resolveSessionListSurfaceOwnership,
            SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
        } = await import('@/components/sessions/shell/surface/sessionListSurfaceOwnership');

        const first = resolveSessionListSurfaceOwnership({
            ownerKey: SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
            interactiveOwnerKey: SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
            visible: false,
            dataActive: false,
        });
        const second = resolveSessionListSurfaceOwnership({
            ownerKey: SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
            interactiveOwnerKey: SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
            visible: false,
            dataActive: false,
        });
        expect(Object.is(first, second)).toBe(true);

        let innerListRenders = 0;
        let innerListMounts = 0;
        let innerListUnmounts = 0;
        const stablePaneState = Object.freeze({
            showLoading: false,
            showEmptyState: false,
            visibleSessionListIndex: [],
        });
        const stableFilterController = Object.freeze({
            sourceAvailable: false,
            displayFilters: { source: 'persisted', show: [] },
            filters: { scope: 'my_work', show: [] },
            retentionScopeKey: 'scope-phone',
            queryHomes: [],
            spacesReady: true,
            viewContext: { kind: 'global' },
            corpusStorage: 'active',
        });
        const retainedState = {
            storageKind: 'persisted',
            pathname: '/',
            sourceScopeKey: 'scope-phone',
            surfaceRoutePathname: '/',
            paneState: stablePaneState,
        };

        vi.doMock('@/components/sessions/shell/SessionsList', () => ({
            SessionsListViewWithFilterController: () => {
                innerListRenders += 1;
                React.useEffect(() => {
                    innerListMounts += 1;
                    return () => { innerListUnmounts += 1; };
                }, []);
                return null;
            },
        }));
        vi.doMock('@/components/sessions/shell/useSessionListPaneProjection', () => ({
            useSessionListPaneProjection: () => stablePaneState,
        }));
        vi.doMock('@/components/sessions/shell/search/useSessionListViewFilterController', () => ({
            useSessionListViewFilterController: () => stableFilterController,
        }));
        vi.doMock('@/components/sessions/shell/sessionListPaneRetention', () => ({
            readRetainedSessionListPaneState: () => retainedState,
            retainSessionListPaneState: () => retainedState,
            setRetainedSessionListPaneQueryMembershipActive: vi.fn(),
            setRetainedSessionListPaneReferenceCorpusActive: vi.fn(),
            updateRetainedSessionListPaneSurfaceRoutePathname: (_identity: unknown, nextPath?: string) => {
                retainedState.surfaceRoutePathname = nextPath ?? '';
                return retainedState;
            },
        }));
        vi.doMock('@/components/sessions/keepOrLetGo/leavingSessionsView', () => ({
            LeavingSessionsProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
        }));
        vi.doMock('@/components/sessions/keepOrLetGo/LeavingFoot', () => ({
            LeavingFoot: () => null,
        }));
        vi.doMock('@/components/navigation/shell/phoneTabNavRow', () => ({
            PhoneTabNavRowLine: () => null,
            usePhoneTabNavRow: () => null,
        }));
        vi.doMock('@/components/ui/presentation/PluginSurfaceFocusEligibility', () => ({
            useLayoutPresentationActive: () => true,
        }));

        const { SessionsListPaneContent } = await import('@/components/sessions/shell/SessionsListPaneContent');

        let setRoutePath!: (nextPath: string) => void;
        function CoveredSessionsListHarness() {
            const [routePath, updateRoutePath] = React.useState('/session/s-0');
            setRoutePath = updateRoutePath;
            return (
                <SessionsListPaneContent
                    fallbackGuidanceVariant="phone"
                    pathname="/"
                    surfaceRoutePathname={routePath}
                    sessionListSurfaceDataActive={false}
                    surfaceOwnership={resolveSessionListSurfaceOwnership({
                        ownerKey: SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
                        interactiveOwnerKey: SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
                        visible: false,
                        dataActive: false,
                    })}
                />
            );
        }

        await renderScreen(<CoveredSessionsListHarness />);

        const rendersAfterMount = innerListRenders;
        expect(innerListMounts).toBe(1);
        expect(innerListUnmounts).toBe(0);

        // Simulate 10 background route transitions while Session List stays mounted behind pushed Sessions.
        for (let i = 1; i <= 10; i += 1) {
            await act(async () => {
                setRoutePath(`/session/s-${i}`);
            });
        }

        // Non-negotiable UX rule: Session List NEVER unmounts behind a pushed Session.
        expect(innerListMounts).toBe(1);
        expect(innerListUnmounts).toBe(0);
        // Cost contract: 0 inner list re-renders while covered across 10 background route changes.
        expect(innerListRenders - rendersAfterMount).toBe(0);
    });

    it('keeps EntityFlatReorder pan drag frames at 0 native measureInWindow calls and 0 JSON.stringify scans per pointer update', async () => {
        vi.resetModules();
        let measureWindowBoundsCalls = 0;
        const capturedPanHandlers: Array<{
            onStart?: (event: { absoluteX: number; absoluteY: number }) => void;
            onUpdate?: (event: { absoluteX: number; absoluteY: number }) => void;
            onEnd?: (event: { absoluteX: number; absoluteY: number }, success: boolean) => void;
            onFinalize?: () => void;
        }> = [];

        vi.doMock('react-native-gesture-handler', () => ({
            GestureDetector: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
            Gesture: {
                Pan: () => {
                    const handlers: (typeof capturedPanHandlers)[number] = {};
                    capturedPanHandlers.push(handlers);
                    const builder = {
                        enabled: () => builder,
                        minDistance: () => builder,
                        runOnJS: () => builder,
                        onTouchesDown: () => builder,
                        onTouchesUp: () => builder,
                        onStart: (cb: typeof handlers.onStart) => { handlers.onStart = cb; return builder; },
                        onUpdate: (cb: typeof handlers.onUpdate) => { handlers.onUpdate = cb; return builder; },
                        onEnd: (cb: typeof handlers.onEnd) => { handlers.onEnd = cb; return builder; },
                        onFinalize: (cb: typeof handlers.onFinalize) => { handlers.onFinalize = cb; return builder; },
                    };
                    return builder;
                },
            },
        }));

        vi.doMock('@/components/ui/treeDragDrop/registry/measureWindowBounds', () => ({
            readWindowBounds: () => null,
            measureWindowBounds: async (_node: unknown, onMeasured?: (bounds: { x: number; y: number; width: number; height: number }) => void) => {
                measureWindowBoundsCalls += 1;
                const bounds = { x: 0, y: 0, width: 320, height: 600 };
                onMeasured?.(bounds);
                return bounds;
            },
        }));

        const { Text } = await import('react-native');
        const {
            EntityFlatReorderList,
            EntityFlatReorderRow,
        } = await import('@/components/ui/treeDragDrop/ui/EntityFlatReorder');

        const items = Array.from({ length: 25 }, (_, i) => ({ id: `row-${i}`, title: `Row ${i}` }));
        const executed: Array<{ itemId: string; anchorId: string | null; placement: string }> = [];
        const binding: EntityFlatReorderBinding = {
            scope: { serverId: 's1', accountId: 'a1' },
            kind: 'todo',
            items,
            getItem: (id) => ({ kind: 'todo', scope: { serverId: 's1', accountId: 'a1' }, todoId: id }),
            getSourceId: (item) => (item.kind === 'todo' ? item.todoId : null),
            resolve: (_sourceId, position) => ({
                status: 'allowed',
                effect: {
                    kind: 'reorder',
                    scope: { serverId: 's1', accountId: 'a1' },
                    anchorId: position.anchorId,
                    placement: position.placement,
                    preview: { verb: 'Move', target: 'Row' },
                } as never,
            }),
            execute: async () => ({ status: 'applied' as const }),
        };

        const screen = await renderScreen(
            <EntityFlatReorderList alwaysOrganizing binding={binding} testID="w54d-flat-reorder">
                {items.map((item) => (
                    <EntityFlatReorderRow key={item.id} id={item.id}>
                        <Text>{item.title}</Text>
                    </EntityFlatReorderRow>
                ))}
            </EntityFlatReorderList>,
        );

        // Register row layout bounds so pointer moves hit real targets and exercise runtime.subscribePointer.
        const layoutViews = screen.tree.root.findAll((node) => typeof node.props?.onLayout === 'function');
        await act(async () => {
            layoutViews.forEach((node, index) => {
                node.props.onLayout({ nativeEvent: { layout: { x: 0, y: index * 24, width: 320, height: 24 } } });
            });
            await Promise.resolve();
            await Promise.resolve();
        });

        const activePan = capturedPanHandlers.find((h) => typeof h.onStart === 'function' && typeof h.onUpdate === 'function');
        expect(activePan).toBeDefined();

        // Start drag (1 initial measurement allowed).
        await act(async () => {
            activePan!.onStart?.({ absoluteX: 50, absoluteY: 20 });
            await Promise.resolve();
            await Promise.resolve();
        });

        measureWindowBoundsCalls = 0;
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        // Simulate 60 pan frames (1 second @ 60fps).
        await act(async () => {
            for (let frame = 1; frame <= 60; frame += 1) {
                activePan!.onUpdate?.({ absoluteX: 50, absoluteY: 20 + frame * 4 });
            }
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(measureWindowBoundsCalls).toBe(0);
        expect(stringifySpy.mock.calls.length).toBe(0);

        await act(async () => {
            activePan!.onEnd?.({ absoluteX: 50, absoluteY: 260 }, false);
            activePan!.onFinalize?.();
            await Promise.resolve();
        });
    });

    it('caches Intl.DateTimeFormat across transcript navigation clock/day formatting calls (0 per-call toLocale* allocations)', async () => {
        vi.resetModules();
        const toLocaleTimeSpy = vi.spyOn(Date.prototype, 'toLocaleTimeString');
        const toLocaleDateSpy = vi.spyOn(Date.prototype, 'toLocaleDateString');
        const OriginalDateTimeFormat = Intl.DateTimeFormat;
        let intlCtorCalls = 0;
        const WrappedDateTimeFormat = function (
            this: Intl.DateTimeFormat,
            locales?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
        ) {
            intlCtorCalls += 1;
            return new OriginalDateTimeFormat(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        WrappedDateTimeFormat.supportedLocalesOf = OriginalDateTimeFormat.supportedLocalesOf;
        vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(WrappedDateTimeFormat);

        const {
            formatTranscriptNavigationClockTime,
            formatTranscriptNavigationDay,
        } = await import('@/components/sessions/transcript/navigation/transcriptNavigationTimeFormat');

        const nowMs = Date.UTC(2026, 11, 9, 12, 0, 0);
        const dayMs = 86_400_000;
        let lastClock = '';
        let lastDay = '';
        for (let i = 0; i < 200; i += 1) {
            lastClock = formatTranscriptNavigationClockTime(nowMs - i * 60_000);
            const ageDays = i < 100 ? i % 30 : 350 + (i % 20);
            lastDay = formatTranscriptNavigationDay(nowMs - ageDays * dayMs, nowMs).date;
        }

        expect(lastClock.length).toBeGreaterThan(0);
        expect(lastDay.length).toBeGreaterThan(0);
        expect(toLocaleTimeSpy).toHaveBeenCalledTimes(0);
        expect(toLocaleDateSpy).toHaveBeenCalledTimes(0);
        expect(intlCtorCalls).toBeLessThanOrEqual(3);
    });
});
