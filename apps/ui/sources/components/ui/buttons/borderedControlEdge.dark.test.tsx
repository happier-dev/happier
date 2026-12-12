import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { darkTheme } = await import('@/theme');
    return createUnistylesMock({ theme: darkTheme });
});

const { KeyHint } = await import('@/components/ui/keyboard/KeyHint');
const { RoundButton } = await import('./RoundButton');
const { ToolbarButton } = await import('./ToolbarButton');

describe('bordered raised controls on dark', () => {
    // Owner 2026-12-12: the border is the control's one line; an inset line under it read as a doubled edge.
    it.each([
        ['secondary button', <RoundButton title="Cancel" display="secondary" testID="control" />],
        ['destructive button', <RoundButton title="Delete" display="destructive" testID="control" />],
        ['toolbar button', <ToolbarButton label="Filter" testID="control" onPress={() => {}} />],
        ['keycap', <KeyHint label="K" testID="control" />],
    ])('draws the %s edge once, on its border', async (_name, control) => {
        const screen = await renderScreen(control);
        const root = screen.findByTestId('control')!;
        const drawn = [root, ...root.findAll((node) => typeof node.type === 'string')]
            .map((node) => flattenTestStyle(typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style));

        expect(drawn.some((style) => Number(style.borderWidth) > 0)).toBe(true);
        expect(drawn.map((style) => String(style.boxShadow ?? '')).filter((shadow) => shadow.includes('inset'))).toEqual([]);
        await screen.unmount();
    });
});
