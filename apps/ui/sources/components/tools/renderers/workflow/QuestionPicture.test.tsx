import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { QuestionPicture } from './QuestionPicture';

// Native image drawing is the boundary; the well and its fitting stay real.
vi.mock('expo-image', () => ({ Image: (props: object) => React.createElement('DecodedImage', props) }));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

it.each([
    { name: 'a wide picture', natural: { width: 1200, height: 800 } },
    { name: 'a picture smaller than its choice', natural: { width: 150, height: 100 } },
    { name: 'a tall picture', natural: { width: 600, height: 800 } },
])('gives a choice the proportions of $name, without an edge around it', async ({ natural }) => {
    const screen = await renderScreen(<QuestionPicture role="choice" testID="choice"
        picture={{ description: 'The garden table', phase: 'ready', uri: 'file:///garden.png' }} />);
    try {
        const area = () => flattenTestStyle(screen.findHostByTestId('choice')?.props.style);
        const layout = async (width: number, height: number) => act(async () => {
            screen.findHostByTestId('choice.image')?.props.onLayout({ nativeEvent: { layout: { width, height } } });
        });
        await layout(200, 150);
        await vi.waitFor(() => expect(screen.findAllByType('DecodedImage')).toHaveLength(1));
        await act(async () => screen.findByType('DecodedImage').props.onLoad({ source: natural }));
        expect(area().aspectRatio).toBe(natural.width / natural.height);
        const height = 200 * natural.height / natural.width;
        await layout(200, height);
        const drawn = flattenTestStyle(screen.findByType('DecodedImage').props.style);
        expect(drawn.width).toBeCloseTo(200);
        expect(drawn.height).toBeCloseTo(height);
    } finally { await screen.unmount(); }
});
