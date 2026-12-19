/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Animated } from 'react-native';
import { expect, it, vi } from 'vitest';

import {
    beginHomeArrival, cancelHomeArrival, finishHomeArrival, HOME_ARRIVAL_STILL_MS,
    presentReadyHome, readHomeArrival, useHomeArrival,
} from '@/components/hub/homeArrival';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { useArrivalFade, useArrivalWordsFade, WelcomeArrivalFadeContext } from './useArrivalFade';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

it('gives the Web Animations words fade two frames before publishing the Home move', async () => {
    const root = createRoot(document.createElement('div'));
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    vi.useFakeTimers();
    setReducedMotionPreferenceOverride(false);

    function Words() {
        const target = React.useRef<React.ComponentRef<typeof Animated.View>>(null);
        const arrival = useHomeArrival();
        const moving = arrival.phase === 'moving' ? arrival : null;
        const opacity = useArrivalWordsFade(target, moving);
        return <Animated.View ref={target} style={{ opacity }} />;
    }

    let withdraw: (() => void) | undefined;
    try {
        await act(async () => root.render(<WelcomeArrivalFadeContext.Provider value><Words /></WelcomeArrivalFadeContext.Provider>));
        await act(async () => { beginHomeArrival({ onButton: true }); });
        await act(async () => { withdraw = presentReadyHome(); });
        expect(animate).toHaveBeenCalledOnce();
        expect(readHomeArrival().phase).toBe('waiting');
        await act(async () => vi.advanceTimersToNextFrame());
        expect(readHomeArrival().phase).toBe('waiting');
        await act(async () => vi.advanceTimersToNextFrame());
        expect(readHomeArrival().phase).toBe('moving');
        expect(animate).toHaveBeenCalledOnce();
    } finally {
        withdraw?.();
        await act(async () => { cancelHomeArrival(); finishHomeArrival(); root.unmount(); });
        setReducedMotionPreferenceOverride(null);
        if (original) Object.defineProperty(HTMLElement.prototype, 'animate', original);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        vi.useRealTimers();
    }
});

it('keeps Welcome mounted until the compositor finishes its still crossfade', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const compositor = { onfinish: null as (() => void) | null, cancel: vi.fn() };
    const animate = vi.fn(() => compositor);
    const fade = { delayMs: 0, durationMs: HOME_ARRIVAL_STILL_MS };
    vi.useFakeTimers();

    function Scene({ onFinish }: Readonly<{ onFinish: () => void }>) {
        const target = React.useRef<React.ComponentRef<typeof Animated.View>>(null);
        const opacity = useArrivalFade(target, fade, null, onFinish);
        return <Animated.View ref={target} style={{ opacity }} />;
    }

    function Welcome() {
        const [visible, setVisible] = React.useState(true);
        const leave = React.useCallback(() => setVisible(false), []);
        return visible ? <Scene onFinish={leave} /> : null;
    }

    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    try {
        await act(async () => root.render(<Welcome />));
        expect(animate).toHaveBeenCalledOnce();
        await act(async () => vi.advanceTimersByTimeAsync(HOME_ARRIVAL_STILL_MS * 2));
        expect(container.firstElementChild).not.toBeNull();
        await act(async () => compositor.onfinish?.());
        expect(container.firstElementChild).toBeNull();
        expect(compositor.cancel).toHaveBeenCalledOnce();
    } finally {
        await act(async () => root.unmount());
        if (original) Object.defineProperty(HTMLElement.prototype, 'animate', original);
        else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
        vi.useRealTimers();
    }
});
