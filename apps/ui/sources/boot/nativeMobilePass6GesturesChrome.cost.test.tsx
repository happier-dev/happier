import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stats = vi.hoisted(() => ({
    gesturePanCalls: 0,
    useAnimatedStyleDepsMissing: 0,
    useAnimatedPropsDepsMissing: 0,
    useDerivedValueDepsMissing: 0,
    fadeInDurationCalls: 0,
    fadeOutDurationCalls: 0,
    cockpitTabBarProps: [] as Array<Record<string, unknown>>,
    missingBySource: {
        nativeFloatingFrame: 0,
        voicePresenceFloat: 0,
        voiceOrb: 0,
        rectFlight: 0,
        slideTransitionFrame: 0,
        slideTransitionBlurLayer: 0,
        sessionInstrumentStrip: 0,
    },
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

vi.mock('react-native-gesture-handler', async () => {
    const { createGestureHandlerMock } = await import('@/dev/testkit/mocks/gestureHandler');
    const base = createGestureHandlerMock();
    return {
        ...base,
        Gesture: {
            ...base.Gesture,
            Pan: () => {
                stats.gesturePanCalls += 1;
                return base.Gesture.Pan();
            },
        },
    };
});

const recordMissingSource = vi.hoisted(() => (stack: string | undefined) => {
    // Inspect the immediate caller frame (frame 2) so ancestor callers are not blamed for child hooks.
    const callerLine = stack?.split('\n')[2] ?? '';
    if (!callerLine) return;
    if (callerLine.includes('NativeFloatingFrame.tsx')) stats.missingBySource.nativeFloatingFrame += 1;
    if (callerLine.includes('VoicePresenceFloat.tsx')) stats.missingBySource.voicePresenceFloat += 1;
    if (callerLine.includes('VoiceOrb.tsx')) stats.missingBySource.voiceOrb += 1;
    if (callerLine.includes('rectFlight.tsx')) stats.missingBySource.rectFlight += 1;
    if (callerLine.includes('SlideTransitionFrame.tsx')) stats.missingBySource.slideTransitionFrame += 1;
    if (callerLine.includes('SlideTransitionBlurLayer.tsx')) stats.missingBySource.slideTransitionBlurLayer += 1;
    if (callerLine.includes('SessionInstrumentStrip.tsx')) stats.missingBySource.sessionInstrumentStrip += 1;
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock();
    const wrapLayoutAnim = (anim: unknown, counter: 'in' | 'out') => {
        const obj = anim as { duration?: (ms: number) => unknown } | undefined;
        return {
            ...(obj ?? {}),
            duration: (ms: number) => {
                if (counter === 'in') stats.fadeInDurationCalls += 1;
                else stats.fadeOutDurationCalls += 1;
                return typeof obj?.duration === 'function' ? obj.duration(ms) : { ms };
            },
        };
    };
    return {
        ...base,
        FadeIn: wrapLayoutAnim(base.FadeIn, 'in'),
        FadeOut: wrapLayoutAnim(base.FadeOut, 'out'),
        useAnimatedStyle: (updater: () => Record<string, unknown>, deps?: unknown[]) => {
            if (deps === undefined) {
                stats.useAnimatedStyleDepsMissing += 1;
                recordMissingSource(new Error().stack);
            }
            return base.useAnimatedStyle(updater);
        },
        useAnimatedProps: (updater: () => Record<string, unknown>, deps?: unknown[]) => {
            if (deps === undefined) {
                stats.useAnimatedPropsDepsMissing += 1;
                recordMissingSource(new Error().stack);
            }
            return base.useAnimatedProps(updater);
        },
        useDerivedValue: (updater: () => unknown, deps?: unknown[]) => {
            if (deps === undefined) {
                stats.useDerivedValueDepsMissing += 1;
                recordMissingSource(new Error().stack);
            }
            return base.useDerivedValue(updater);
        },
    };
});

vi.mock('@/components/ui/glass/blurMaterial', () => ({
    isNativeBlurAvailable: () => true,
    getBlurViewComponent: () =>
        React.forwardRef((props: Record<string, unknown>, ref: unknown) =>
            React.createElement('BlurView', { ...props, ref })),
}));

vi.mock('@/components/navigation/mobile/chrome/bars/CockpitTabBar', () => ({
    CockpitTabBar: (props: Record<string, unknown>) => {
        stats.cockpitTabBarProps.push(props);
        return React.createElement('CockpitTabBarMock', props);
    },
}));

vi.mock('@/hooks/inbox/useInboxSummary', () => ({
    useSharedInboxSummary: () => ({ count: 2, needsYouCount: 1 }),
}));

vi.mock('@/hooks/inbox/useInboxAvailable', () => ({
    useInboxAvailable: () => true,
}));

vi.mock('@/hooks/session/useSessionsHaveAttention', () => ({
    useSessionsHaveAttention: () => true,
}));

vi.mock('@/components/workflows/gating/workflowsDestinationAccess', () => ({
    useWorkflowsDestinationAccess: () => ({ discoverable: true }),
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    useSetting: (key: string) => {
        if (key === 'tabBarSize') return 'default';
        if (key === 'tabBarShowLabels') return true;
        if (key === 'tabBarInboxBadgeEnabled') return true;
        if (key === 'tabBarSessionsBadgeEnabled') return true;
        return undefined;
    },
    useSessionUsage: () => null,
    useSessionProjectScmSummarySnapshot: () => null,
});
});

vi.mock('@/components/voice/presence/VoiceMark', () => ({
    VoiceMark: () => React.createElement('VoiceMarkMock'),
}));

vi.mock('@/components/voice/presence/VoiceStatusLine', () => ({
    VoiceStatusLine: () => React.createElement('VoiceStatusLineMock'),
}));

vi.mock('@/components/voice/presence/VoiceTargetIdentity', () => ({
    VoiceTargetIdentity: () => React.createElement('VoiceTargetIdentityMock'),
}));

vi.mock('@/components/ui/glass/GlassPanel', () => ({
    GlassPanel: (props: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('GlassPanelMock', props, props.children),
}));

import { useSharedValue } from 'react-native-reanimated';
import { FloatingFrame } from '@happier-dev/plugin-ui/presentation';
import {
    RetainedPresentationFramePlacementContext,
    type RetainedPresentationNativeMotion,
} from '@/components/ui/presentation/retainedPresentationSlots';

const { NativeFloatingFrame } = await import('@/components/companion/interaction/NativeFloatingFrame');
const { useVoicePresenceDrag } = await import('@/components/voice/presence/useVoicePresenceDrag');
const { VoicePresenceFloat } = await import('@/components/voice/presence/VoicePresenceFloat');
const { VoiceOrb } = await import('@/components/voice/presence/VoiceOrb');
const { useMainAppTabDefinitions } = await import('@/components/navigation/mobile/chrome/bars/useMainAppTabDefinitions');
const { MainAppTabBar } = await import('@/components/navigation/mobile/chrome/bars/MainAppTabBar');
const {
    useRectFlight,
    useRectFlip,
    useEnterFromRect,
    useEnterFromRectMember,
} = await import('@/components/ui/motion/rectFlight');
const { SlideTransitionFrame } = await import('@/components/ui/motion/SlideTransitionFrame');
const { SessionInstrumentStrip } = await import('@/components/sessions/agentInput/instrumentStrip/SessionInstrumentStrip');

describe('W34-C Native Mobile Pass 6 — Gestures, Voice Chrome, Phone Tab Bar, FLIP/Slide Motion & Composer Strip Cost Contracts', () => {
    beforeEach(() => {
        stats.gesturePanCalls = 0;
        stats.useAnimatedStyleDepsMissing = 0;
        stats.useAnimatedPropsDepsMissing = 0;
        stats.useDerivedValueDepsMissing = 0;
        stats.fadeInDurationCalls = 0;
        stats.fadeOutDurationCalls = 0;
        stats.cockpitTabBarProps.length = 0;
        for (const key of Object.keys(stats.missingBySource) as Array<keyof typeof stats.missingBySource>) {
            stats.missingBySource[key] = 0;
        }
    });

    afterEach(async () => {
        await standardCleanup();
    });

    it('NativeFloatingFrame reuses both native Gesture.Pan recognizers, passes explicit useAnimatedStyle deps, and keeps motion context stable across parent re-renders', async () => {
        const seenMotions: Array<RetainedPresentationNativeMotion | null> = [];
        const rect = { x: 40, y: 50, width: 200, height: 165 } as const;
        const availableRect = { x: 0, y: 0, width: 800, height: 600 } as const;
        const controls = <View />;
        const onRectChange = vi.fn();
        const onModeChange = vi.fn();

        function MotionObserver() {
            const motion = React.useContext(RetainedPresentationFramePlacementContext)?.nativeMotion ?? null;
            seenMotions.push(motion);
            return <View />;
        }

        function Harness({ tick }: Readonly<{ tick: number }>) {
            return (
                <View testID={`tick-${tick}`}>
                    <FloatingFrame
                        mode="floating"
                        rect={rect}
                        availableRect={availableRect}
                        aspectRatio={1.6}
                        moveInput="chrome"
                        nativeBinding={NativeFloatingFrame}
                        controls={controls}
                        accessibilityLabel="Viewer"
                        onRectChange={onRectChange}
                        onModeChange={onModeChange}
                    >
                        <MotionObserver />
                    </FloatingFrame>
                </View>
            );
        }

        const screen = await renderScreen(<Harness tick={0} />);
        for (let tick = 1; tick <= 5; tick += 1) {
            await screen.update(<Harness tick={tick} />);
        }

        // BEFORE: 2 * 6 = 12 Gesture.Pan() creations, 12 missing deps, 6 distinct motion objects
        // AFTER: 2 Gesture.Pan() creations (1 pan + 1 resize), 0 missing deps, 1 stable motion identity
        expect(stats.gesturePanCalls).toBe(2);
        expect(stats.missingBySource.nativeFloatingFrame).toBe(0);
        expect(new Set(seenMotions).size).toBe(1);
    });

    it('useVoicePresenceDrag does not tear down and recreate native Gesture.Pan across unchanged renders', async () => {
        const bounds = { minX: 12, maxX: 300, minY: 44, maxY: 700 } as const;
        const initialPoint = { x: 300, y: 700 } as const;
        const noDragRegions = [] as const;
        const onDragRelease = vi.fn();
        const containerSize = { width: 56, height: 56 } as const;

        const hook = await renderHook(
            ({ tick }: Readonly<{ tick: number }>) => {
                void tick;
                return useVoicePresenceDrag({
                    bounds,
                    initialPoint,
                    noDragRegions,
                    onDragRelease,
                    anchors: 'orb',
                    containerSize,
                });
            },
            { initialProps: { tick: 0 } },
        );

        const firstGesture = hook.getCurrent().gesture;
        for (let tick = 1; tick <= 5; tick += 1) {
            await hook.rerender({ tick });
        }

        // BEFORE: 6 Gesture.Pan() creations (inline resolveReleaseTarget invalidated useMemo)
        // AFTER: 1 Gesture.Pan() creation and identical gesture reference
        expect(stats.gesturePanCalls).toBe(1);
        expect(hook.getCurrent().gesture).toBe(firstGesture);
    });

    it('VoicePresenceFloat and VoiceOrb pass explicit useAnimatedStyle deps and reuse layout handlers / FadeIn-FadeOut builders', async () => {
        const anchorRef = React.createRef<View | null>();
        const onOpenSection = vi.fn();
        const shouldSuppressPress = vi.fn(() => false);
        const voice = {
            live: true,
            ended: null,
            tone: 'active',
            statusLabel: 'Speaking',
            primaryActionLabel: 'End',
            primaryActionHint: null,
            targetSessionAddress: null,
            onPrimaryAction: vi.fn(),
        } as unknown as React.ComponentProps<typeof VoiceOrb>['voice'];

        function Harness({ tick }: Readonly<{ tick: number }>) {
            const renderOrb = React.useCallback(
                (render: { shouldSuppressPress: () => boolean; translateX: ReturnType<typeof useSharedValue<number>>; hostWidth: number }) => (
                    <VoiceOrb
                        voice={voice}
                        anchorRef={anchorRef}
                        sectionOpen={false}
                        onOpenSection={onOpenSection}
                        shouldSuppressPress={render.shouldSuppressPress}
                        translateX={render.translateX}
                        hostWidth={render.hostWidth}
                        testID="pass6-orb"
                    />
                ),
                [],
            );
            return (
                <View testID={`voice-tick-${tick}`}>
                    <VoicePresenceFloat
                        width={56}
                        height={56}
                        restingBottomInset={90 + (tick % 2) * 0}
                        edgeInset={16}
                        minimumTop={48}
                        testID="pass6-float"
                    >
                        {renderOrb}
                    </VoicePresenceFloat>
                </View>
            );
        }

        const screen = await renderScreen(<Harness tick={0} />);
        const host = screen.findByTestId('pass6-float')!;
        const initialHostOnLayout = host.props.onLayout;
        await act(async () => {
            host.props.onLayout({ nativeEvent: { layout: { width: 390, height: 844 } } });
        });
        await screen.update(<Harness tick={1} />);
        expect(screen.findByTestId('pass6-float')!.props.onLayout).toBe(initialHostOnLayout);

        // Mount VoiceOrb once, snapshot builder count, then trigger 4 re-renders via status label updates
        const sharedX = { value: 20, get: () => 20, set: () => {} } as never;
        await screen.update(
            <VoiceOrb
                voice={{ ...voice, statusLabel: 'Speaking 0' } as typeof voice}
                anchorRef={anchorRef}
                sectionOpen={false}
                onOpenSection={onOpenSection}
                shouldSuppressPress={shouldSuppressPress}
                translateX={sharedX}
                hostWidth={390}
                testID="pass6-orb"
            />,
        );
        const fadeInAfterMount = stats.fadeInDurationCalls;
        const fadeOutAfterMount = stats.fadeOutDurationCalls;

        for (let tick = 1; tick <= 4; tick += 1) {
            await screen.update(
                <VoiceOrb
                    voice={{ ...voice, statusLabel: `Speaking ${tick}` } as typeof voice}
                    anchorRef={anchorRef}
                    sectionOpen={false}
                    onOpenSection={onOpenSection}
                    shouldSuppressPress={shouldSuppressPress}
                    translateX={sharedX}
                    hostWidth={390}
                    testID="pass6-orb"
                />,
            );
        }

        expect(stats.missingBySource.voicePresenceFloat).toBe(0);
        expect(stats.missingBySource.voiceOrb).toBe(0);
        // VoiceOrb must not allocate fresh FadeIn.duration / FadeOut.duration on every status tick render
        expect(stats.fadeInDurationCalls - fadeInAfterMount).toBe(0);
        expect(stats.fadeOutDurationCalls - fadeOutAfterMount).toBe(0);
    });

    it('useMainAppTabDefinitions and MainAppTabBar keep tab arrays, metrics, and press handlers referentially stable across re-renders', async () => {
        const hook = await renderHook(
            ({ tick }: Readonly<{ tick: number }>) => {
                void tick;
                return useMainAppTabDefinitions();
            },
            { initialProps: { tick: 0 } },
        );
        const firstDefs = hook.getCurrent();
        for (let tick = 1; tick <= 4; tick += 1) {
            await hook.rerender({ tick });
        }
        // BEFORE: 5 fresh arrays; AFTER: 1 memoized array
        expect(hook.getCurrent()).toBe(firstDefs);

        const onTabPress = vi.fn();
        const destinations = {
            tabs: [{ id: 'bots', label: 'Bots', icon: 'robot' as const }],
            onPress: vi.fn(),
            onTabLongPress: vi.fn(),
        } as const;

        const screen = await renderScreen(
            <MainAppTabBar activeTab="sessions" onTabPress={onTabPress} destinations={destinations} trailingAccessory={<View key="a" />} />,
        );
        for (let i = 1; i <= 4; i += 1) {
            // Change only trailingAccessory so MainAppTabBar commits without changing tabs/metrics/handlers.
            await screen.update(
                <MainAppTabBar activeTab="sessions" onTabPress={onTabPress} destinations={destinations} trailingAccessory={<View key={`a-${i}`} />} />,
            );
        }

        expect(stats.cockpitTabBarProps.length).toBe(5);
        const first = stats.cockpitTabBarProps[0]!;
        for (const next of stats.cockpitTabBarProps.slice(1)) {
            expect(next.tabs).toBe(first.tabs);
            expect(next.metrics).toBe(first.metrics);
            expect(next.onSurfacePress).toBe(first.onSurfacePress);
            expect(next.onTabLongPress).toBe(first.onTabLongPress);
        }
    });

    it('rectFlight primitives (useRectFlight, useRectFlip, useEnterFromRect, useEnterFromRectMember) pass explicit deps on all 7 worklets', async () => {
        const origin = { x: 10, y: 20, width: 100, height: 40 } as const;

        function Harness() {
            const flight = useRectFlight();
            const flip = useRectFlip({ reducedMotion: false, initialProgress: 1 });
            const enter = useEnterFromRect(origin, { reducedMotion: false });
            const member = useEnterFromRectMember(enter.group, 0);
            return <View testID="rect-flight-harness" style={[flight.style as never, flip.style as never, enter.contentStyle as never, member as never]} />;
        }

        const screen = await renderScreen(<Harness />);
        await screen.update(<Harness />);

        // BEFORE: 7 missing deps per render (14 across 2 renders)
        // AFTER: 0 missing deps
        expect(stats.missingBySource.rectFlight).toBe(0);
    });

    it('SlideTransitionFrame and SlideTransitionBlurLayer pass explicit deps across all 3 layers without recreating native blur/layer worklets', async () => {
        function Harness({ tick }: Readonly<{ tick: number }>) {
            const progress = useSharedValue(0);
            return (
                <SlideTransitionFrame
                    progress={progress}
                    previous={<View testID="prev" />}
                    current={<View testID={`curr-${tick}`} />}
                    next={<View testID="next" />}
                    blur
                    reducedMotion={false}
                    testID="slide"
                />
            );
        }

        const screen = await renderScreen(<Harness tick={0} />);
        for (let tick = 1; tick <= 3; tick += 1) {
            await screen.update(<Harness tick={tick} />);
        }

        // BEFORE: 3 layer useAnimatedStyle + 3 native blur useAnimatedProps missing deps per render = 24
        // AFTER: 0 missing deps
        expect(stats.missingBySource.slideTransitionFrame).toBe(0);
        expect(stats.missingBySource.slideTransitionBlurLayer).toBe(0);
    });

    it('SessionInstrumentStrip InstrumentEntrance wrappers pass explicit deps and avoid allocating fresh FadeOut builders per render', async () => {
        const badges = [
            { key: 'b1', label: 'A', tone: 'neutral' as const },
            { key: 'b2', label: 'B', tone: 'neutral' as const },
            { key: 'b3', label: 'C', tone: 'neutral' as const },
            { key: 'b4', label: 'D', tone: 'neutral' as const },
        ];

        const screen = await renderScreen(
            <SessionInstrumentStrip
                connectionStatus={{ text: 'Connected 0', color: '#0a0', dotColor: '#0a0' }}
                statusBadges={badges}
            />,
        );
        const fadeOutAfterMount = stats.fadeOutDurationCalls;

        for (let i = 1; i <= 4; i += 1) {
            await screen.update(
                <SessionInstrumentStrip
                    connectionStatus={{ text: `Connected ${i}`, color: '#0a0', dotColor: '#0a0' }}
                    statusBadges={badges}
                />,
            );
        }

        // BEFORE: missing deps on every InstrumentEntrance on every render + fresh FadeOut.duration() on every render
        // AFTER: 0 missing deps + 0 extra FadeOut.duration() calls across re-renders
        expect(stats.missingBySource.sessionInstrumentStrip).toBe(0);
        expect(stats.fadeOutDurationCalls - fadeOutAfterMount).toBe(0);
    });
});
