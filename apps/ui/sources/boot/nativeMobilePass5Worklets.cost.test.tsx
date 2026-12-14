import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stats = vi.hoisted(() => ({
    measureCalls: 0,
    useAnimatedStyleDepsMissing: 0,
    useAnimatedPropsDepsMissing: 0,
    capturedStyleUpdaters: [] as Array<() => Record<string, unknown>>,
    settings: {
        visualEffectsLevel: 'subtle',
        animatedNumbers: true,
    } as Record<string, unknown>,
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

vi.mock('expo-linear-gradient', () => ({
    LinearGradient: React.forwardRef((props: Record<string, unknown>, ref: unknown) =>
        React.createElement('LinearGradient', { ...props, ref })),
}));

vi.mock('@react-native-masked-view/masked-view', () => ({
    default: (props: Record<string, unknown>) =>
        React.createElement('MaskedView', props, props.children as React.ReactNode),
}));

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock();
    return {
        ...base,
        measure: () => {
            stats.measureCalls += 1;
            return { x: 0, y: 0, width: 200, height: 24, pageX: 0, pageY: 0 };
        },
        useAnimatedStyle: (updater: () => Record<string, unknown>, deps?: unknown[]) => {
            if (deps === undefined) {
                stats.useAnimatedStyleDepsMissing += 1;
            }
            stats.capturedStyleUpdaters.push(updater);
            return base.useAnimatedStyle(updater);
        },
        useAnimatedProps: (updater: () => Record<string, unknown>, deps?: unknown[]) => {
            if (deps === undefined) {
                stats.useAnimatedPropsDepsMissing += 1;
            }
            return base.useAnimatedProps(updater);
        },
    };
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    useSetting: (key: string) => stats.settings[key],
});
});

const { ShimmerView } = await import('@/components/ui/feedback/ShimmerView');
const { usePressFeedback } = await import('@/components/ui/interactions/usePressFeedback');
const { AnimatedNumber } = await import('@/components/instrument/AnimatedNumber');
const { GaugeRing } = await import('@/components/instrument/gauge/GaugeRing');
const { CollectionSpaceSwipeTitle } = await import('@/components/ui/lists/collection/CollectionSpaceSwipeZone');
const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
const { CodeLineRow } = await import('@/components/ui/code/view/CodeLineRow');

describe('W31-Q Native Mobile Pass 5 — Reanimated Worklet Deps, Per-Frame Measure & Handler Stability Cost Contracts', () => {
    beforeEach(() => {
        stats.measureCalls = 0;
        stats.useAnimatedStyleDepsMissing = 0;
        stats.useAnimatedPropsDepsMissing = 0;
        stats.capturedStyleUpdaters.length = 0;
    });

    afterEach(async () => {
        await standardCleanup();
    });

    it('ShimmerView avoids synchronous UI-thread measure() on every animation frame, passes explicit useAnimatedStyle deps, and keeps LinearGradient start/end stable', async () => {
        const screen = await renderScreen(
            <ShimmerView animationEnabled>
                <React.Fragment>placeholder</React.Fragment>
            </ShimmerView>,
        );

        // Simulate layout measurement and 60 animation frame evaluations of the worklet.
        const container = screen.root.findAll((node) => typeof node.props?.onLayout === 'function')[0];
        if (container) {
            await act(async () => {
                container.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 200, height: 24 } } });
            });
        }
        const styleUpdater = stats.capturedStyleUpdaters[stats.capturedStyleUpdaters.length - 1]!;
        let lastStyle: Record<string, unknown> = {};
        for (let frame = 0; frame < 60; frame += 1) {
            lastStyle = styleUpdater();
        }

        expect(stats.measureCalls).toBe(0);
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);
        expect(lastStyle).toHaveProperty('transform');

        const gradientBefore = screen.root.findByType('LinearGradient' as never);
        const startBefore = gradientBefore.props.start;
        const endBefore = gradientBefore.props.end;

        await screen.update(
            <ShimmerView animationEnabled duration={1800}>
                <React.Fragment>placeholder</React.Fragment>
            </ShimmerView>,
        );
        const gradientAfter = screen.root.findByType('LinearGradient' as never);
        expect(Object.is(startBefore, gradientAfter.props.start)).toBe(true);
        expect(Object.is(endBefore, gradientAfter.props.end)).toBe(true);

        await screen.unmount();
    });

    it('usePressFeedback passes explicit useAnimatedStyle deps and preserves onPressIn/onPressOut identity across re-renders', async () => {
        const hook = await renderHook(() => usePressFeedback());
        const first = hook.getCurrent();
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);

        const second = await hook.rerender();
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);
        expect(Object.is(first.onPressIn, second.onPressIn)).toBe(true);
        expect(Object.is(first.onPressOut, second.onPressOut)).toBe(true);

        // Observable contract preserved: press-in sets progress to 1, press-out returns to 0.
        second.onPressIn();
        expect(second.progress.value).toBe(1);
        second.onPressOut();
        expect(second.progress.value).toBe(0);

        await hook.unmount();
    });

    it('AnimatedNumber passes explicit useAnimatedStyle deps across pulse + every GlyphCell and keeps GlyphCell onLayout stable', async () => {
        const format = (v: number) => v.toLocaleString('en-US');
        const screen = await renderScreen(
            <AnimatedNumber value={12345} format={format} emphasisPulse testID="anim-num" />,
        );
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);

        const driversBefore = screen.root.findAll((node) => typeof node.props?.onLayout === 'function');
        expect(driversBefore.length).toBeGreaterThanOrEqual(6);
        const firstLayoutBefore = driversBefore[0]!.props.onLayout;

        await screen.update(
            <AnimatedNumber value={12346} format={format} emphasisPulse testID="anim-num" />,
        );
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);
        const driversAfter = screen.root.findAll((node) => typeof node.props?.onLayout === 'function');
        // Leading digit '1' was unchanged, so its onLayout handler stays referentially identical.
        expect(Object.is(firstLayoutBefore, driversAfter[0]!.props.onLayout)).toBe(true);

        await screen.unmount();
    });

    it('GaugeRing passes explicit useAnimatedProps deps and keeps root size style stable across re-renders', async () => {
        const fillPct = { value: 42, get: () => 42, set: () => {} } as any;
        const strokeColor = { value: '#00ff00', get: () => '#00ff00', set: () => {} } as any;

        const screen = await renderScreen(
            <GaugeRing fillPct={fillPct} strokeColor={strokeColor} size={20} trackColor="#cccccc" testID="gauge-ring" />,
        );
        expect(stats.useAnimatedPropsDepsMissing).toBe(0);
        const sizeStyleBefore = (screen.findByTestId('gauge-ring')!.props.style as unknown[])[1];

        await screen.update(
            <GaugeRing fillPct={fillPct} strokeColor={strokeColor} size={20} trackColor="#dddddd" testID="gauge-ring" />,
        );
        expect(stats.useAnimatedPropsDepsMissing).toBe(0);
        const sizeStyleAfter = (screen.findByTestId('gauge-ring')!.props.style as unknown[])[1];
        expect(Object.is(sizeStyleBefore, sizeStyleAfter)).toBe(true);

        await screen.unmount();
    });

    it('CollectionSpaceSwipeTitle passes explicit deps on all 4 useAnimatedStyle hooks', async () => {
        const track = { value: 0, get: () => 0, set: () => {} } as any;
        const screen = await renderScreen(
            <CollectionSpaceSwipeTitle track={track} previousLabel="Inbox" nextLabel="Archive">
                <React.Fragment>Sessions</React.Fragment>
            </CollectionSpaceSwipeTitle>,
        );
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);
        await screen.unmount();
    });

    it('SegmentedTabBar SlidingThumb passes explicit useAnimatedStyle deps once measured', async () => {
        const tabs = [
            { id: 'chat', label: 'Chat' },
            { id: 'files', label: 'Files' },
        ];
        const screen = await renderScreen(
            <SegmentedTabBar tabs={tabs} activeTabId="chat" onSelectTab={() => {}} testIDPrefix="pass5-tabs" />,
        );
        await act(async () => {
            screen.findByTestId('pass5-tabs:chat')!.props.onLayout({
                nativeEvent: { layout: { x: 0, width: 64, y: 0, height: 28 } },
            });
        });
        expect(screen.findByTestId('pass5-tabs:thumb')).not.toBeNull();
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);
        await screen.unmount();
    });

    it('CodeLineRow CodeLineLiveTint passes explicit useAnimatedStyle deps and preserves tint style identity', async () => {
        const liveTintOpacity = { value: 0.4, get: () => 0.4, set: () => {} } as any;
        const line = {
            id: 'line-1',
            sourceIndex: 0,
            kind: 'add' as const,
            oldLine: null,
            newLine: 1,
            renderPrefixText: '+',
            renderCodeText: 'const x = 1;',
            renderIsHeaderLine: false,
            selectable: true,
        };
        const screen = await renderScreen(
            <CodeLineRow
                line={line}
                advancedTokens={null}
                selected={false}
                liveTintOpacity={liveTintOpacity}
            />,
        );
        expect(stats.useAnimatedStyleDepsMissing).toBe(0);
        await screen.unmount();
    });
});
