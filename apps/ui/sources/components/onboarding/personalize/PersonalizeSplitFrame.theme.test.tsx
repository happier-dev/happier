import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { darkTheme } from '@/theme';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { darkTheme: dark } = await import('@/theme');
    return createUnistylesMock({ theme: dark });
});

afterEach(() => standardCleanup());

// R3-2: after an OS theme switch the column kept a light fill under dark ink. Its surface and seam are the theme's own
// tokens (which the web runtime repaints live), never a value chosen from `theme.dark` and a literal colour.
it('paints the narration column with the theme\'s surface and divider tokens', async () => {
    const { PersonalizeSplitFrame } = await import('./PersonalizeSplitFrame');
    const screen = await renderScreen(<PersonalizeSplitFrame testID="frame" orientation="narration-left" narration={null} stage={null} />);
    try {
        const pane = StyleSheet.flatten(screen.findByTestId('frame-narration-pane')!.props.style);
        expect(pane.borderRightColor).toBe(darkTheme.colors.border.divider);
        expect([undefined, darkTheme.colors.surface.base]).toContain(pane.backgroundColor);
    } finally {
        await screen.unmount();
    }
});
