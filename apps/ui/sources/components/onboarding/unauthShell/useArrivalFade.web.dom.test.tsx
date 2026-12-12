/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Animated, View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { HOME_ARRIVAL_STILL_MS } from '@/components/hub/homeArrival';
import { useArrivalFade } from './useArrivalFade';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

it('keeps Welcome mounted until the compositor finishes its still crossfade', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const compositor = { onfinish: null as (() => void) | null, cancel: vi.fn() };
    const animate = vi.fn(() => compositor);
    const fade = { delayMs: 0, durationMs: HOME_ARRIVAL_STILL_MS };
    vi.useFakeTimers();

    function Scene({ onFinish }: Readonly<{ onFinish: () => void }>) {
        const target = React.useRef<View>(null);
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
