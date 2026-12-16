import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';

const window = vi.hoisted(() => ({ fontScale: 1 }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: window.fontScale }),
        Dimensions: { get: () => ({ width: 390, height: 844, scale: 3, fontScale: window.fontScale }) },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

afterEach(() => {
    window.fontScale = 1;
    standardCleanup();
});

/** The largest accessibility size on iOS (AX5), as React Native reports it. */
const IOS_LARGEST_ACCESSIBILITY_SCALE = 3.571;

/** The height of the row's second line (the one that holds the age) at a system text size. */
async function secondLineHeight(fontScale: number): Promise<number> {
    window.fontScale = fontScale;
    const { Platform } = await import('react-native');
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const { Text } = await import('@/components/ui/text/Text');
    const { HappierCollectionRowContent } = await import('@happier-dev/plugin-ui/presentation');
    const screen = await renderScreen(
        <HappierCollectionRowContent density="compact" touchCompact fills={{ selected: '#eee', hover: '#f5f5f5' }} textScale={1}
            title={<Text>Reply to the review on the settings modal</Text>}
            lines={[{ key: 'detail', start: <Text testID="line-words">Draft · Hello there</Text>, end: <Text>2h</Text> }]} />,
    );
    // The nearest box above the words with a height of its own is the line itself (the start slot has none).
    let node = screen.findByTestId('line-words')!.parent;
    while (node && typeof flattenTestStyle(node.props.style).height !== 'number') node = node.parent;
    const height = flattenTestStyle(node!.props.style).height as number;
    await screen.unmount();
    return height;
}

describe('a Session row at the largest system text size', { timeout: 240_000 }, () => {
    it('grows its second line with the words instead of clipping them and the age', async () => {
        const { resolveHappierTypeScale } = await import('@happier-dev/plugin-ui/presentation/typeScale');
        // The line's words are meta text, which the system draws this many times larger.
        const wordsPx = Math.ceil(resolveHappierTypeScale('meta', 'ios').lineHeight * IOS_LARGEST_ACCESSIBILITY_SCALE);
        expect(await secondLineHeight(1)).toBeLessThan(wordsPx);
        expect(await secondLineHeight(IOS_LARGEST_ACCESSIBILITY_SCALE)).toBeGreaterThanOrEqual(wordsPx);
    });
});
