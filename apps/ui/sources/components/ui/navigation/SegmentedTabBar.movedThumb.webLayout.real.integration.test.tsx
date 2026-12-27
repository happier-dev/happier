// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { SegmentedTabBar } from './SegmentedTabBar';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
// The sliding thumb is a real react-native-web view, so Chromium measures the box it draws.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await import('react-native');
    // A moved thumb is drawn where its value went, as Reanimated does without a React render.
    const useSharedValue = (initial: number) => {
        const [, redraw] = React.useReducer((count: number) => count + 1, 0);
        return React.useState(() => {
            let current = initial;
            return { get value() { return current; }, set value(next: number) { if (next !== current) { current = next; redraw(); } } };
        })[0];
    };
    return { ...createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } }), useSharedValue };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

// A browser reports a segment whose size changed, not one that only moved.
installWebLayoutBridge({ sizeChangesOnly: true });
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps the thumb on the chosen segment when an earlier one arrives or grows', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const chosen = [{ id: 'tokens', label: 'Tokens' }, { id: 'cost', label: 'Cost' }];
    const rows = [
        chosen,
        [{ id: 'requests', label: 'Requests' }, ...chosen],
        [{ id: 'requests', label: 'Requests', count: '1,204' }, ...chosen],
    ];
    try {
        const offsets: number[] = [];
        for (const tabs of rows) {
            await act(async () => root.render(<SegmentedTabBar role="radiogroup" segmentSizing="content"
                tabs={tabs} activeTabId="tokens" onSelectTab={() => {}} testIDPrefix="metric" />));
            const layout = await measureWebLayout(host, { viewport: { width: 600, height: 120 }, settle: replay => act(replay) });
            offsets.push(Math.abs(Math.round(layout.rect('metric:thumb').left - layout.rect('metric:tokens').left)));
        }
        expect(offsets).toEqual(rows.map(() => 0));
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
