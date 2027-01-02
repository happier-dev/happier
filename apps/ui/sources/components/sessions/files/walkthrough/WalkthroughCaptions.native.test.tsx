import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit/render/renderScreen';
import { installNativeHostDom } from '@/dev/testkit/mocks/nativeHostDom';
import { WalkthroughCaptionLane, createWalkthroughCaptionFocus } from './WalkthroughCaptions';
import type { WalkthroughLetteredCaption } from './walkthroughReading';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: process.env.HAPPIER_UI_TEST_NATIVE_PLATFORM === 'ios' ? 'ios' : 'android' });
});

vi.mock('@/registries/readDesignIllustrationsAsset', () => ({
    readDesignIllustrationsCatalogText: async () => '[]',
}));

vi.mock('@/components/ui/popover/Popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal, {
        maxHeight: 400, maxWidth: 390, placement: 'bottom', presentation: 'sheet',
    });
});

afterEach(() => vi.unstubAllGlobals());

it('shows a caption and requests its reading line when the native sheet lays out', async () => {
    const createNativeHost = installNativeHostDom();
    const focus = createWalkthroughCaptionFocus();
    const path = 'example.txt';
    const caption: WalkthroughLetteredCaption = {
        key: 'caption', letter: 'A', path, stopId: 'stop', stopNumber: 1, stopTitle: 'Change',
        changeRef: 'change', hunkIndex: 0, side: 'after', startLine: 1, endLine: 1, text: 'Updated line',
    };
    const screen = await renderScreen(
        <WalkthroughCaptionLane path={path} focus={focus} captions={[caption]}
            unifiedDiff={'diff --git a/example.txt b/example.txt\n--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n'}>
            {lane => <View>
                {lane.interactionLines?.map(line => <View key={line.id}>
                    {lane.renderLeadingLane?.(line)}
                    {lane.scrollToLineId === line.id ? <View testID={`caption-landed-${line.newLine}`} /> : null}
                </View>)}
            </View>}
        </WalkthroughCaptionLane>,
        { createNodeMock: createNativeHost },
    );
    try {
        expect(screen.findHostByTestId('caption-landed-1')).toBeNull();
        await screen.pressByTestIdAsync('walkthrough-caption-marker-A');
        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('walkthrough-caption-sheet'), 'onLayout',
                { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 312 } } });
        });
        expect(screen.getTextContent()).toContain('Updated line');
        expect(screen.findHostByTestId('caption-landed-1')).not.toBeNull();
    } finally {
        await screen.unmount();
    }
});
