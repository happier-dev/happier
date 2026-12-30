// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge } from '@/dev/testkit/render/measureWebLayout';

// Real React Native Web in a DOM: the keys go to whatever holds the browser's focus.
vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await import('react-native');
    const mock = createReanimatedModuleMock();
    const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
    return { ...mock, ...Animated, default: Animated };
});
// The recycler draws what its viewport holds; jsdom has none, so the first rows stand in for it.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true, renderItemLimit: 6 }));

installWebLayoutBridge();
const { SelectionList } = await import('../SelectionList');

it('End then Enter chooses the last row of a virtualized list without a search field, though that row is not drawn yet', () => {
    const onSelect = vi.fn();
    const rootStep = { id: 'root', virtualization: 'force' as const, sections: [{ kind: 'static' as const, id: 'rows',
        options: Array.from({ length: 40 }, (_, index) => ({ id: `row-${index}`, testID: `row-${index}`, label: `Row ${index}` })) }] };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(<SelectionList testID="list" rootStep={rootStep} onSelect={onSelect}
        listAccessibilityLabel="Rows" disableTransitions maxHeight={300} />));
    try {
        const row = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        const first = row('row-0')!;
        (first.tabIndex >= 0 ? first : first.querySelector<HTMLElement>('[tabindex="0"]')!).focus();
        const press = (key: string) => act(() => {
            document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        });
        press('End');
        expect(row('row-39')).toBeNull();
        expect(document.activeElement?.getAttribute('role')).toBe('listbox');
        press('Enter');
        expect(onSelect.mock.calls.map(([id]) => id)).toEqual(['row-39']);
        // Back among the drawn rows, focus stands on the row again.
        press('Home');
        expect(row('row-0')!.contains(document.activeElement)).toBe(true);
    } finally {
        act(() => root.unmount());
        host.remove();
    }
});
