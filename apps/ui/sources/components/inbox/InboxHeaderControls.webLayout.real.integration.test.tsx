// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { HappierPageHeader } from '@happier-dev/plugin-ui/presentation';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { InboxHeaderControls } from './InboxHeaderControls';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await import('react-native');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();

// 667 is the list beside an open item in a 1440 px window; 420 is its narrowest column.
it.each([[667, true], [420, false]])('keeps every Inbox header control inside a list of %i px beside an open item', async (width, countsFit) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <View testID="list" style={{ width }}>
                <HappierPageHeader title="Inbox" description="2 decisions, 3 blocked sessions" actions={<InboxHeaderControls
                    before={<View testID="history" style={{ width: 84, height: 32, flexShrink: 0 }} />}
                    tabs={<SegmentedTabBar segmentSizing="content" overflow={{ label: 'More', testID: 'view:more' }} testIDPrefix="view"
                        tabs={[{ id: 'needs', label: 'Needs you', count: '5' }, { id: 'updates', label: 'Updates', count: '70' }, { id: 'mentions', label: 'Mentions' }]}
                        activeTabId="needs" onSelectTab={() => {}} />}
                    after={<View testID="first" style={{ width: 32, height: 32, flexShrink: 0 }} />} />} />
            </View>,
        ));
        const layout = await measureWebLayout(host, { viewport: { width: 900, height: 300 }, settle: replay => act(replay) });
        const list = layout.rect('list');
        for (const id of ['history', 'view:needs', 'first']) {
            expect(layout.rect(id).left, id).toBeGreaterThanOrEqual(list.left - 0.5);
            expect(layout.rect(id).right, id).toBeLessThanOrEqual(list.right + 0.5);
        }
        expect(layout.rect('view:needs').right).toBeLessThanOrEqual(layout.rect('first').left + 0.5);
        // Where there is room nothing folds away.
        if (countsFit) {
            expect(layout.rects.has('view:more')).toBe(false);
            expect(host.querySelector('[data-testid="view:updates"]')?.textContent).toContain('70');
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
