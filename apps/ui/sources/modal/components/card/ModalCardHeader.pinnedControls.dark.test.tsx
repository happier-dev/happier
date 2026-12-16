import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';
import { parseThemeColor } from '@/theme/parseThemeColor';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
// Dark floating glass is nearly all backdrop: its own paint is a hair, so a control standing on that paint alone is see-through.
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { darkTheme } = await import('@/theme');
    return createUnistylesMock({ theme: darkTheme, rt: { themeName: 'dark', colorScheme: 'dark' } });
});

const { ModalCardHeader } = await import('./ModalCardHeader');

afterEach(() => standardCleanup());

it('hides the rows that pass under a dark sheet\'s pinned Back and Close', async () => {
    const screen = await renderScreen(
        <ModalCardHeader part="controls" scrolled presentation="question" title="How should it build?"
            back={{ onPress: () => {} }} onClose={() => {}} />,
    );
    const grounds = screen.findAllByTestId('modal-card-header-control-ground')
        .filter(node => typeof node.type === 'string')
        .map(node => parseThemeColor(String(flattenTestStyle(node.props.style).backgroundColor))?.alpha());
    expect(grounds).toEqual([1, 1]);
});
