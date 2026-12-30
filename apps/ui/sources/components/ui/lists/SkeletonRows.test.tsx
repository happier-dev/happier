import React from 'react';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { installUiListsCommonModuleMocks } from './uiListsTestHelpers';

const animation = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
installUiListsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeNativeMock({ platformOS: 'ios' }, {
            Animated: { loop: () => animation },
        });
    },
});

it('keeps the native title placeholder still when Reduce Motion is on', async () => {
    const { SkeletonTitle } = await import('./SkeletonRows');
    try {
        setReducedMotionPreferenceOverride(false);
        const screen = await renderScreen(<SkeletonTitle lineHeight={24} testID="held-title" />);
        try {
            expect(screen.findByTestId('held-title')).not.toBeNull();
            expect(animation.start).toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }

        animation.start.mockClear();
        setReducedMotionPreferenceOverride(true);
        const still = await renderScreen(<SkeletonTitle lineHeight={24} testID="held-title" />);
        try {
            expect(still.findByTestId('held-title')).not.toBeNull();
            expect(animation.start).not.toHaveBeenCalled();
        } finally {
            await still.unmount();
        }
    } finally {
        setReducedMotionPreferenceOverride(null);
    }
});
