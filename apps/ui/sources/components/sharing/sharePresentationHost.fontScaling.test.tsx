import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

afterEach(async () => {
    await standardCleanup();
    vi.resetModules();
});

describe('Share sheet text size', () => {
    it('scales an action and a fact with the text size setting, and a row line from its own size', async () => {
        const { Platform } = await import('react-native');
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        // The global harness supplies in-memory MMKV at the native boundary; the preference itself is the real one.
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        getStorage().getState().applyLocalSettings({ uiFontScale: 1.4 }, { persist: false });
        const { useSharePresentationHost } = await import('./sharePresentationHost');
        const { ItemSubtitleTextStyleProvider } = await import('@/components/ui/lists/ItemSubtitleText');
        const { resolveHappierTypeScale } = await import('@happier-dev/plugin-ui/presentation/typeScale');
        function Texts() {
            const { Text } = useSharePresentationHost();
            return <>
                <Text testID="action" tone="destructive">Remove access</Text>
                <Text testID="fact" variant="meta">Fact</Text>
                <ItemSubtitleTextStyleProvider value={{ fontSize: 12, lineHeight: 16 }}><Text testID="row-line">Owner</Text></ItemSubtitleTextStyleProvider>
            </>;
        }
        const screen = await renderScreen(<Texts />);
        const size = (id: string) => flattenTestStyle(screen.findByTestId(id)!.props.style).fontSize;
        expect(size('row-line')).toBeCloseTo(12 * 1.4);
        expect(size('fact')).toBeCloseTo(resolveHappierTypeScale('meta', 'ios').fontSize * 1.4);
        // Without a size of its own the text has nothing to scale and stays at the platform default.
        expect(size('action')).toBeCloseTo(resolveHappierTypeScale('label', 'ios').fontSize * 1.4);
    });
});
