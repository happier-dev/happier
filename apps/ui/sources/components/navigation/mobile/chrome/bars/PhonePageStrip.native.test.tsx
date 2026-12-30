import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installNavigationCommonModuleMocks } from '@/components/ui/navigation/navigationTestHelpers';
import { PhonePageStripView } from './PhonePageStrip';

vi.mock('@react-native-masked-view/masked-view', () => ({ default: 'MaskedView' }));
installNavigationCommonModuleMocks({
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock(
        { platformOS: 'ios' }, { View: 'View', Pressable: 'Pressable' },
    ),
    unistyles: async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
});

it('reveals an offscreen page selected before layout and adapts to resizing and another selection', async () => {
    const tabs = ['overview', 'changes', 'files'].map(id => ({ id, label: id, icon: 'folder' as const }));
    const onSelect = vi.fn();
    const scrollTo = vi.fn<(options: { x: number; animated: boolean }) => void>();
    const strip = (activeId: string) => <PhonePageStripView tabs={tabs} activeId={activeId} onSelect={onSelect} />;
    const screen = await renderScreen(strip('files'), {
        createNodeMock: (element) => element.type === 'ScrollView' ? { scrollTo } : null,
    });
    try {
        const scroller = () => screen.findByType('ScrollView');
        const layout = (x: number, width: number) => ({ nativeEvent: { layout: { x, y: 0, width, height: 32 } } });
        await act(async () => {
            scroller().props.onLayout(layout(0, 130));
            scroller().props.onContentSizeChange?.(330, 32);
            scroller().props.onLayout(layout(0, 130));
            for (const [index, tab] of tabs.entries()) {
                screen.findHostByTestId(`session-phone-page-strip:${tab.id}`)!.props.onLayout?.(layout(index * 110, 110));
            }
        });
        expect(scrollTo.mock.lastCall?.[0].x).toBe(200);
        await act(async () => scroller().props.onLayout(layout(0, 100)));
        expect(scrollTo.mock.lastCall?.[0].x).toBe(230);
        await screen.update(strip('overview'));
        expect(scrollTo.mock.lastCall?.[0].x).toBe(0);
    } finally { await screen.unmount(); }
});
