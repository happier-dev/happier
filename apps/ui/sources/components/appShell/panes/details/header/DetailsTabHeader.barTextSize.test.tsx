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

vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

afterEach(() => {
    window.fontScale = 1;
    standardCleanup();
});

/** iOS's largest size before the accessibility sizes (xxxLarge), as React Native reports it. */
const IOS_LARGEST_STANDARD_SCALE = 1.353;
/** The largest accessibility size (AX5). */
const IOS_LARGEST_ACCESSIBILITY_SCALE = 3.571;

async function renderHeader(fontScale: number) {
    window.fontScale = fontScale;
    const { Platform } = await import('react-native');
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const { Text } = await import('@/components/ui/text/Text');
    const { DetailsTabHeader } = await import('./DetailsTabHeader');
    const screen = await renderScreen(
        <DetailsTabHeader testID="hdr" title="Reply to the review on the settings modal"
            metaLeading={<Text testID="pill-words">3 running</Text>}
            meta={[{ key: 'agent', text: 'Codex' }]}
            body="Words under the band keep the reader's size." />,
    );
    const multiplier = (testID: string) => screen.findByTestId(testID)!.props.maxFontSizeMultiplier as number | undefined;
    const result = {
        title: multiplier('hdr.title'),
        pill: multiplier('pill-words'),
        body: multiplier('hdr.body'),
        bandHeight: flattenTestStyle(screen.findByTestId('hdr')!.props.style).height,
    };
    await screen.unmount();
    return result;
}

describe('a details header at the largest text sizes', { timeout: 240_000 }, () => {
    it('stops its title, live line and pill where iOS bars stop growing, and leaves the body to grow', async () => {
        const atLargest = await renderHeader(IOS_LARGEST_ACCESSIBILITY_SCALE);
        expect(atLargest.title).toBe(IOS_LARGEST_STANDARD_SCALE);
        expect(atLargest.pill).toBe(IOS_LARGEST_STANDARD_SCALE);
        expect(atLargest.body).toBeUndefined();
        // The band makes room for the words as drawn: no taller than at the cap itself.
        expect(atLargest.bandHeight).toBe((await renderHeader(IOS_LARGEST_STANDARD_SCALE)).bandHeight);
    });
});

describe('a tab badge at the largest text sizes', () => {
    it('stops over a tab glyph and grows with the row it sits in', async () => {
        const { TabBadge } = await import('@/components/ui/navigation/tabBadge/TabBadge');
        const screen = await renderScreen(<>
            <TabBadge variant="count" value={12} testID="tab" />
            <TabBadge variant="diff" added={40} removed={3} changedFileCount={2} testID="git" />
            <TabBadge variant="count" value={12} inline testID="row" />
        </>);
        const words = (testID: string) => screen.findByTestId(testID)!.findAll(node => String(node.type) === 'Text')
            .map(node => node.props.maxFontSizeMultiplier as number | undefined);
        expect(words('tab')).toEqual([IOS_LARGEST_STANDARD_SCALE]);
        expect(words('git')).toEqual([IOS_LARGEST_STANDARD_SCALE, IOS_LARGEST_STANDARD_SCALE]);
        expect(words('row')).toEqual([undefined]);
        await screen.unmount();
    });
});
