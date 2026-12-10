import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Animated, View } from 'react-native';

import { renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stats = vi.hoisted(() => ({
    skiaPathCount: 0,
    skiaRectCount: 0,
    skiaCanvasProps: [] as Array<Record<string, unknown>>,
    skiaGroupProps: [] as Array<Record<string, unknown>>,
    maskedViewProps: [] as Array<Record<string, unknown>>,
    cancelAnimationCalls: [] as unknown[],
    rrectCalls: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const base = createReanimatedModuleMock({ settleTimingCallbacks: false });
    return {
        ...base,
        useFrameCallback: () => ({ setActive: vi.fn(), isActive: false, callbackId: 1 }),
        cancelAnimation: (sv: unknown) => {
            stats.cancelAnimationCalls.push(sv);
            base.cancelAnimation();
        },
    };
});

vi.mock('@shopify/react-native-skia', async () => {
    const { createReactNativeSkiaMock } = await import('@/dev/testkit/mocks/reactNativeSkia');
    const base = createReactNativeSkiaMock();
    return {
        ...base,
        Canvas: (props: Record<string, unknown>) => {
            stats.skiaCanvasProps.push(props);
            return React.createElement('SkiaCanvas', props, props.children as React.ReactNode);
        },
        Group: (props: Record<string, unknown>) => {
            stats.skiaGroupProps.push(props);
            return React.createElement('SkiaGroup', props, props.children as React.ReactNode);
        },
        Path: (props: Record<string, unknown>) => {
            stats.skiaPathCount += 1;
            return React.createElement('SkiaPath', props);
        },
        Rect: (props: Record<string, unknown>) => {
            stats.skiaRectCount += 1;
            return React.createElement('SkiaRect', props);
        },
        RoundedRect: (props: Record<string, unknown>) => React.createElement('SkiaRoundedRect', props),
        DiffRect: (props: Record<string, unknown>) => React.createElement('SkiaDiffRect', props),
        rect: (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h }),
        rrect: (r: unknown, rx: number, ry: number) => {
            stats.rrectCalls += 1;
            return { rect: r, rx, ry };
        },
    };
});

vi.mock('@react-native-masked-view/masked-view', () => ({
    default: (props: Record<string, unknown>) => {
        stats.maskedViewProps.push(props);
        return React.createElement('MaskedView', props, props.maskElement as React.ReactNode, props.children as React.ReactNode);
    },
}));

vi.mock('expo-linear-gradient', () => ({
    LinearGradient: (props: Record<string, unknown>) => React.createElement('LinearGradient', props),
}));

vi.mock('@/components/sessions/bots/face/useBotFaceMotionEligibility', () => ({
    useBotFaceMotionEligibility: () => ({
        ref: { current: null },
        id: 'bot-1',
        measure: () => {},
        presented: true,
        eligible: true,
    }),
}));

vi.mock('@/utils/runtime/useHostActivelyViewed', () => ({
    readHostActivelyViewed: () => true,
    useHostActivelyViewedEffect: () => {},
}));

vi.mock('@/components/sessions/bots/face/botFaceIdle', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@/components/sessions/bots/face/botFaceIdle')>();
    return {
        ...orig,
        registerBotFaceBrain: () => ({
            setMood: () => {},
            setFocused: () => {},
            release: () => {},
        }),
    };
});

const { QRCode } = await import('@/components/qr/QRCode');
const { PlusPlus } = await import('@/components/ui/buttons/PlusPlus');
const { BotFaceMotion } = await import('@/components/sessions/bots/face/BotFaceMotion');
const { Shaker } = await import('@/components/ui/feedback/Shaker');
const { SoftSlideTransitionFrame } = await import('@/components/ui/motion/SoftSlideTransitionFrame');
const { ApiTokenRevealDone } = await import('@/components/settings/apiTokens/ApiTokenReveal');

describe('W73 Pass #12 — Skia QRCode, MaskedView, Reanimated & RN Animated cost contracts', () => {
    beforeEach(() => {
        stats.skiaPathCount = 0;
        stats.skiaRectCount = 0;
        stats.skiaCanvasProps = [];
        stats.skiaGroupProps = [];
        stats.maskedViewProps = [];
        stats.cancelAnimationCalls = [];
        stats.rrectCalls = 0;
    });

    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
    });

    it('QRCode collapses hundreds of per-module Skia Path/Rect elements into a single compound Path and preserves Canvas/Group/locator identities', async () => {
        const screen = await renderScreen(
            <QRCode
                data="happier://pair?token=abcdefghijklmnopqrstuvwxyz0123456789"
                size={200}
            />,
        );

        expect(stats.skiaPathCount).toBe(1);
        expect(stats.skiaRectCount).toBe(0);
        const firstRrectCalls = stats.rrectCalls;

        await screen.update(
            <QRCode
                data="happier://pair?token=abcdefghijklmnopqrstuvwxyz0123456789"
                size={200}
                foregroundColor="#111111"
            />,
        );

        expect(stats.skiaCanvasProps[0]?.style).toBe(stats.skiaCanvasProps[1]?.style);
        expect(stats.skiaGroupProps[0]?.transform).toBe(stats.skiaGroupProps[1]?.transform);
        expect(stats.rrectCalls).toBe(firstRrectCalls);
    });

    it('PlusPlus preserves MaskedView maskElement identity across re-renders with identical fontSize', async () => {
        const screen = await renderScreen(<PlusPlus fontSize={18} />);
        await screen.update(<PlusPlus fontSize={18} />);
        await screen.update(<PlusPlus fontSize={18} />);

        expect(stats.maskedViewProps).toHaveLength(3);
        expect(stats.maskedViewProps[1]?.maskElement).toBe(stats.maskedViewProps[0]?.maskElement);
        expect(stats.maskedViewProps[2]?.maskElement).toBe(stats.maskedViewProps[0]?.maskElement);
    });

    it('BotFaceMotion cancels restingFade Reanimated animation on unmount', async () => {
        const renderFace = () => <View />;
        const screen = await renderScreen(
            <BotFaceMotion mood="working" mode="reactions" visible={true} size={32} turns="none">
                {renderFace}
            </BotFaceMotion>,
        );
        await screen.update(
            <BotFaceMotion mood="done" mode="reactions" visible={true} size={32} turns="none">
                {renderFace}
            </BotFaceMotion>,
        );
        await screen.unmount();

        expect(stats.cancelAnimationCalls.length).toBeGreaterThanOrEqual(1);
    });

    it('Shaker stops running sequence on unmount and SoftSlideTransitionFrame stops active parallel animation on overlap/unmount', async () => {
        const stopSpies: Array<ReturnType<typeof vi.fn>> = [];
        const seqSpy = vi.spyOn(Animated, 'sequence').mockImplementation(() => {
            const stop = vi.fn();
            stopSpies.push(stop);
            return { start: vi.fn(), stop, reset: vi.fn() } as unknown as Animated.CompositeAnimation;
        });
        const parallelStopSpies: Array<ReturnType<typeof vi.fn>> = [];
        const parSpy = vi.spyOn(Animated, 'parallel').mockImplementation(() => {
            const stop = vi.fn();
            parallelStopSpies.push(stop);
            return { start: vi.fn(), stop, reset: vi.fn() } as unknown as Animated.CompositeAnimation;
        });

        const shakerRef = React.createRef<{ shake: () => void }>();
        const shakerScreen = await renderScreen(<Shaker ref={shakerRef} />);
        shakerRef.current?.shake();
        shakerRef.current?.shake();
        expect(stopSpies.length).toBe(2);
        expect(stopSpies[0]).toHaveBeenCalledTimes(1);
        await shakerScreen.unmount();
        expect(stopSpies[1]).toHaveBeenCalledTimes(1);

        const slideScreen = await renderScreen(
            <SoftSlideTransitionFrame transitionKey="k1" direction="forward" reducedMotion={false}>
                <View />
            </SoftSlideTransitionFrame>,
        );
        await slideScreen.update(
            <SoftSlideTransitionFrame transitionKey="k2" direction="forward" reducedMotion={false}>
                <View />
            </SoftSlideTransitionFrame>,
        );
        await slideScreen.update(
            <SoftSlideTransitionFrame transitionKey="k3" direction="forward" reducedMotion={false}>
                <View />
            </SoftSlideTransitionFrame>,
        );
        expect(parallelStopSpies.length).toBeGreaterThanOrEqual(2);
        expect(parallelStopSpies[0]).toHaveBeenCalledTimes(1);
        await slideScreen.unmount();
        expect(parallelStopSpies[parallelStopSpies.length - 1]).toHaveBeenCalledTimes(1);

        seqSpy.mockRestore();
        parSpy.mockRestore();
    });

    it('ApiTokenRevealDone allocates Animated.Value once and does not re-interpolate on parent re-renders', async () => {
        const interpolateSpy = vi.spyOn(Animated.Value.prototype, 'interpolate');
        const screen = await renderScreen(
            <ApiTokenRevealDone revealKey="r1" reducedMotion={false} onClose={() => {}} />,
        );
        const afterFirst = interpolateSpy.mock.calls.length;
        await screen.update(
            <ApiTokenRevealDone revealKey="r1" reducedMotion={false} onClose={() => {}} />,
        );
        await screen.update(
            <ApiTokenRevealDone revealKey="r1" reducedMotion={false} onClose={() => {}} />,
        );

        expect(afterFirst).toBe(1);
        expect(interpolateSpy.mock.calls.length).toBe(1);
    });
});
