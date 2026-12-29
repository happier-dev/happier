import * as React from 'react';
import { Animated } from 'react-native';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

import { Shaker as NativeShaker, type ShakeInstance } from './Shaker';
import { Shaker as WebShaker } from './Shaker.web';

it.each([
    { platform: 'native', Shaker: NativeShaker },
    { platform: 'web', Shaker: WebShaker },
])('honors Reduce Motion when invoking the $platform shake', async ({ platform, Shaker }) => {
    const ref = React.createRef<ShakeInstance>();
    const animate = vi.fn();
    const sequence = vi.spyOn(Animated, 'sequence');
    const screen = await renderScreen(<Shaker ref={ref} />, { createNodeMock: () => ({ animate }) });
    const animation = platform === 'native' ? sequence : animate;
    try {
        setReducedMotionPreferenceOverride(true);
        ref.current!.shake();
        expect.soft(animation).not.toHaveBeenCalled();

        animation.mockClear();
        setReducedMotionPreferenceOverride(false);
        ref.current!.shake();
        expect(animation).toHaveBeenCalledOnce();
    } finally {
        setReducedMotionPreferenceOverride(null);
        await screen.unmount();
        sequence.mockRestore();
    }
});
