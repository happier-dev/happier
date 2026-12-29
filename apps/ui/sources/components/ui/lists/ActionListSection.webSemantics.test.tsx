/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { installUiListsCommonModuleMocks } from './uiListsTestHelpers';

installUiListsCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });

it('exposes checked semantics on a grouping radio and pressed semantics on a toggle', async () => {
    const { ActionListSection } = await import('./ActionListSection');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ActionListSection actions={[
            { id: 'group', label: 'Group by project', selected: true, singleChoice: true, onPress: () => {} },
            { id: 'toggle', label: 'Show archived', selected: true, onPress: () => {} },
        ]} />));
        const radio = host.querySelector('[role="radio"]');
        const toggle = host.querySelector('[role="button"]');
        expect(radio?.getAttribute('aria-checked')).toBe('true');
        expect(toggle?.getAttribute('aria-pressed')).toBe('true');
        expect(radio?.getAttribute('aria-pressed')).toBeNull();
        expect(toggle?.getAttribute('aria-checked')).toBeNull();
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
