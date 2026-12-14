/** @vitest-environment jsdom */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { Easing } from 'react-native';
import { expect, it, vi } from 'vitest';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { WizardStepDots } from './WizardStepDots';

vi.mock('react-native', async () => {
    const rnw = await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
    // RNW deliberately swaps in instant timing under NODE_ENV=test. Exercise its shipped driver.
    const { default: timing } = await vi.importActual<{ default: typeof rnw.Animated }>('react-native-web/dist/vendor/react-native/Animated/AnimatedImplementation');
    const { default: View } = await vi.importActual<{ default: typeof rnw.Animated.View }>('react-native-web/dist/vendor/react-native/Animated/components/AnimatedView');
    return { ...rnw, Animated: { ...rnw.Animated, ...timing, View } };
});
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

it.each([false, true])('updates dot widths without React frame commits (reduced motion: %s)', async reducedMotion => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let commits = 0;
    const element = (step: number) => <React.Profiler id="dots" onRender={() => { commits += 1; }}>
        <WizardStepDots currentStepIndex={step} stepCount={5} />
    </React.Profiler>;
    const advance = async (frames = 20) => {
        for (let frame = 0; frame < frames; frame += 1) {
            await React.act(async () => { vi.advanceTimersByTime(16); });
        }
    };
    try {
        setReducedMotionPreferenceOverride(reducedMotion);
        await React.act(async () => { root.render(element(0)); });
        await advance();
        await React.act(async () => { root.render(element(1)); });
        const before = commits;
        const dots = container.querySelector('[role="progressbar"]')!.children;
        await advance(5);
        const progress = reducedMotion ? 1 : Easing.inOut(Easing.ease)(80 / 200);
        expect(parseFloat(getComputedStyle(dots[1]).width)).toBeCloseTo(7 + 7 * progress);
        await advance(15);
        expect(commits - before).toBe(0);
        expect(getComputedStyle(dots[0]).width).toBe('7px');
        expect(getComputedStyle(dots[1]).width).toBe('14px');
    } finally {
        await React.act(async () => { root.unmount(); });
        container.remove();
        setReducedMotionPreferenceOverride(null);
        vi.useRealTimers();
    }
});
