import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const metrics = vi.hoisted(() => ({
    windowWidth: 390,
    windowHeight: 844,
    usePresentationWindowDimensionsCalls: 0,
    useDeviceTypeCalls: 0,
    useHardwareKeyboardCalls: 0,
    useReducedMotionCalls: 0,
    panCreates: 0,
    animatedStyleCalls: [] as Array<{ hasDeps: boolean; depsLength: number | null }>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default },
        useWindowDimensions: () => ({
            width: metrics.windowWidth,
            height: metrics.windowHeight,
            scale: 3,
            fontScale: 1,
        }),
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('react-native-gesture-handler', () => {
    const makeChain = () => {
        const gesture: Record<string, unknown> = {};
        const chain = () => gesture;
        for (const method of [
            'withTestId',
            'enabled',
            'minDistance',
            'maxDistance',
            'maxDelay',
            'numberOfTaps',
            'minPointers',
            'maxPointers',
            'enableTrackpadTwoFingerGesture',
            'hitSlop',
            'activeOffsetX',
            'activeOffsetY',
            'failOffsetX',
            'failOffsetY',
            'onStart',
            'onUpdate',
            'onEnd',
            'onFinalize',
            'onTouchesUp',
            'onTouchesCancelled',
            'runOnJS',
        ]) {
            gesture[method] = chain;
        }
        return gesture;
    };
    return {
        PointerType: { TOUCH: 0, STYLUS: 1, MOUSE: 2, OTHER: 3 },
        Gesture: {
            Pan: () => {
                metrics.panCreates += 1;
                return makeChain();
            },
            Pinch: () => makeChain(),
            Tap: () => makeChain(),
            LongPress: () => makeChain(),
            Simultaneous: (...gestures: unknown[]) => ({ kind: 'simultaneous', gestures }),
            Exclusive: (...gestures: unknown[]) => ({ kind: 'exclusive', gestures }),
            Race: (...gestures: unknown[]) => ({ kind: 'race', gestures }),
        },
        GestureDetector: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    };
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock();
    return {
        ...base,
        useAnimatedStyle: (updater: () => Record<string, unknown>, deps?: ReadonlyArray<unknown>) => {
            metrics.animatedStyleCalls.push({
                hasDeps: Array.isArray(deps),
                depsLength: Array.isArray(deps) ? deps.length : null,
            });
            return typeof updater === 'function' ? updater() : {};
        },
    };
});

vi.mock('react-native-worklets', () => ({
    scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

vi.mock('@/utils/platform/responsive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return {
        ...actual,
        usePresentationWindowDimensions: () => {
            metrics.usePresentationWindowDimensionsCalls += 1;
            return {
                width: metrics.windowWidth,
                height: metrics.windowHeight,
                scale: 3,
                fontScale: 1,
            };
        },
        useDeviceType: () => {
            metrics.useDeviceTypeCalls += 1;
            return 'phone' as const;
        },
    };
});

vi.mock('@/components/ui/selectionList/useHardwareKeyboard', () => ({
    useHardwareKeyboard: () => {
        metrics.useHardwareKeyboardCalls += 1;
        return false;
    },
}));

vi.mock('@/hooks/ui/useReducedMotionPreference', () => ({
    useReducedMotionPreference: () => {
        metrics.useReducedMotionCalls += 1;
        return false;
    },
    readReducedMotionPreference: () => false,
}));

vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal),
);

vi.mock('@/components/ui/icons/Icon', () => ({
    ICON_SIZE: { xs: 12, sm: 16, md: 20, lg: 24 },
    Icon: (props: Record<string, unknown>) => React.createElement('Icon', props),
}));

afterEach(() => {
    standardCleanup();
    metrics.windowWidth = 390;
    metrics.windowHeight = 844;
    metrics.usePresentationWindowDimensionsCalls = 0;
    metrics.useDeviceTypeCalls = 0;
    metrics.useHardwareKeyboardCalls = 0;
    metrics.useReducedMotionCalls = 0;
    metrics.panCreates = 0;
    metrics.animatedStyleCalls = [];
    vi.restoreAllMocks();
});

const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { DetailPhoneMoreMenu } = await import('@/components/navigation/mobile/chrome/bars/detailPhoneNavigation');
const { CollectionSpaceSwipeZone, useCollectionSpaceSwipeTrack } = await import('@/components/ui/lists/collection/CollectionSpaceSwipeZone');
const { useZoomableViewport } = await import('@/components/ui/media/zoom/useZoomableViewport');
const { SelectionListFooter } = await import('@/components/ui/selectionList/SelectionListFooter');
const { SelectionListSearchHeaderLeadingSlot } = await import('@/components/ui/selectionList/SelectionListSearchHeaderLeadingSlot');
const { summarizeUsagePopoverRefresh } = await import('@/components/navigation/shell/sidebarFooter/usagePopoverRefresh');
const { formatPreviewProgressMegabytes } = await import('@/components/ui/media/MediaDownloadProgress');
const { SourceControlOperationsLogSection } = await import('@/components/sessions/files/SourceControlOperationsLogSection');

describe('W59-A mobile native & Hermes Pass #4 cost contracts', () => {
    it('closed DropdownMenu triggers hold zero window/keyboard/device/motion subscriptions until opened', async () => {
        const items = [
            { id: 'a', title: 'Alpha', subtitle: 'A very long descriptive subtitle that exceeds thirty six chars' },
            { id: 'b', title: 'Beta' },
        ];
        const renderAllClosed = () => (
            <>
                {Array.from({ length: 12 }, (_, index) => (
                    <DropdownMenu
                        key={index}
                        open={false}
                        onOpenChange={() => {}}
                        items={items}
                        selectedId="a"
                        onSelect={() => {}}
                        trigger={null}
                    />
                ))}
            </>
        );

        const screen = await renderScreen(renderAllClosed());
        expect(metrics.usePresentationWindowDimensionsCalls).toBe(0);
        expect(metrics.useHardwareKeyboardCalls).toBe(0);
        expect(metrics.useReducedMotionCalls).toBe(0);
        expect(metrics.useDeviceTypeCalls).toBe(0);

        await screen.update(
            <DropdownMenu
                open={true}
                onOpenChange={() => {}}
                items={items}
                selectedId="a"
                onSelect={() => {}}
                trigger={null}
            />,
        );
        expect(metrics.usePresentationWindowDimensionsCalls).toBe(1);
        expect(metrics.useHardwareKeyboardCalls).toBe(1);
        expect(metrics.useReducedMotionCalls).toBe(1);
        expect(metrics.useDeviceTypeCalls).toBe(1);
    });

    it('closed DetailPhoneMoreMenu skips building menu item rows and icons until opened', async () => {
        let titleReads = 0;
        const makeEntry = (id: string, kind: 'page' | 'companion') => ({
            id,
            get title() {
                titleReads += 1;
                return `Tab ${id}`;
            },
            icon: 'terminal' as const,
            kind,
            pinned: false,
            pinnable: true,
        });
        const entries = [makeEntry('files', 'page'), makeEntry('git', 'page'), makeEntry('runs', 'companion')];
        const pinnedEntries = [makeEntry('chat', 'page')];

        const renderMenu = (open: boolean, activeId: string) => (
            <DetailPhoneMoreMenu
                testIDPrefix="session-cockpit"
                nativeAnchorTestID="session-native-more-anchor"
                native={true}
                surfaceId={{ kind: 'detail', pageKind: 'session' } as any}
                preferences={{} as any}
                entries={entries}
                pinnedEntries={pinnedEntries}
                activeId={activeId}
                activeTrigger={null}
                open={open}
                onOpenChange={() => {}}
                onSelect={() => {}}
                onCustomize={() => {}}
            />
        );

        const screen = await renderScreen(renderMenu(false, 'chat'));
        await screen.update(renderMenu(false, 'files'));
        await screen.update(renderMenu(false, 'git'));
        expect(titleReads).toBe(0);

        await screen.update(renderMenu(true, 'git'));
        expect(titleReads).toBeGreaterThan(0);
    });

    it('CollectionSpaceSwipeZone pays zero window/gesture cost when disabled and never recreates Pan on active prop/width updates', async () => {
        function Harness(props: { enabled: boolean; canPrevious: boolean; canNext: boolean; onCommit: (d: -1 | 1) => void }) {
            const track = useCollectionSpaceSwipeTrack();
            return (
                <CollectionSpaceSwipeZone
                    testID="space-swipe"
                    track={track}
                    enabled={props.enabled}
                    canPrevious={props.canPrevious}
                    canNext={props.canNext}
                    onCommit={props.onCommit}
                >
                    <React.Fragment />
                </CollectionSpaceSwipeZone>
            );
        }

        const screen = await renderScreen(
            <Harness enabled={false} canPrevious={false} canNext={false} onCommit={() => {}} />,
        );
        expect(metrics.usePresentationWindowDimensionsCalls).toBe(0);
        expect(metrics.panCreates).toBe(0);

        await screen.update(<Harness enabled={true} canPrevious={true} canNext={true} onCommit={() => {}} />);
        expect(metrics.panCreates).toBe(1);

        for (let step = 1; step <= 4; step += 1) {
            metrics.windowWidth = 390 + step * 10;
            await screen.update(
                <Harness
                    enabled={true}
                    canPrevious={step % 2 === 0}
                    canNext={step % 2 === 1}
                    onCommit={() => {}}
                />,
            );
        }
        expect(metrics.panCreates).toBe(1);
    });

    it('useZoomableViewport and SelectionList animated headers/footers supply explicit useAnimatedStyle dependency arrays', async () => {
        function ZoomHarness() {
            useZoomableViewport({
                imageSize: { width: 1200, height: 800 },
                viewportSize: { width: 390, height: 844 },
            });
            return null;
        }

        metrics.animatedStyleCalls = [];
        await renderScreen(
            <>
                <ZoomHarness />
                <SelectionListFooter testID="footer" hints={[{ id: 'esc', label: 'Esc', description: 'Close' }]} />
                <SelectionListSearchHeaderLeadingSlot rootTestID="search" canPop={false} reducedMotion={false} />
            </>,
        );
        expect(metrics.animatedStyleCalls.length).toBeGreaterThanOrEqual(6);
        expect(metrics.animatedStyleCalls.every((call) => call.hasDeps && (call.depsLength ?? 0) > 0)).toBe(true);
    });

    it('migrated Intl/date/number sites use cached formatters with zero uncached toLocale* calls', async () => {
        const toLocaleStringSpy = vi.spyOn(Date.prototype, 'toLocaleString');
        const toLocaleTimeStringSpy = vi.spyOn(Date.prototype, 'toLocaleTimeString');

        for (let i = 0; i < 100; i += 1) {
            const summary = summarizeUsagePopoverRefresh({
                refresh: {
                    keys: ['k1'],
                    refreshingByKey: { k1: false },
                    errorsByKey: { k1: 'rate_limited' },
                    backoffRetryAtByKey: { k1: 1_760_000_000_000 + i * 1000 },
                    run: async () => {},
                },
                names: new Map(),
                unavailableRowKeys: new Set(),
                presentIdentity: () => ({ label: null, email: null, accountId: null }),
                identitiesHidden: true,
            });
            expect(summary.error).toBeTruthy();
        }
        expect(toLocaleStringSpy).toHaveBeenCalledTimes(0);

        const logEntries = Array.from({ length: 5 }, (_, index) => ({
            id: `op-${index}`,
            sessionId: 'sess-1',
            operation: 'commit' as const,
            status: 'success' as const,
            timestamp: 1_760_000_000_000 + index * 60_000,
            detail: `step ${index}`,
        }));
        await renderScreen(
            <SourceControlOperationsLogSection
                theme={{
                    colors: {
                        text: { primary: '#111', secondary: '#666' },
                        border: { default: '#ddd' },
                        surface: { inset: '#f5f5f5', selected: '#eee' },
                        input: { background: '#fff' },
                        state: { success: { foreground: '#0a0' }, neutral: { foreground: '#666' } },
                    },
                    space: { s2: 2, s4: 4, s6: 6, s8: 8, s10: 10 },
                }}
                currentSessionId="sess-1"
                operationLog={logEntries as any}
                formatOperationActor={() => 'sess-1'}
            />,
        );
        expect(toLocaleTimeStringSpy).toHaveBeenCalledTimes(0);

        const formatted = formatPreviewProgressMegabytes({ receivedBytes: 2_100_000, totalBytes: 8_400_000 });
        expect(formatted.loaded).toBeTruthy();
        expect(formatted.total).toBeTruthy();
    });
});
