/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installAgentInputCommonModuleMocks } from '../agentInputTestHelpers';

installAgentInputCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });

const { AgentInputScrollableChipRow } = await import('./AgentInputScrollableChipRow');

it('moves to the next visible, enabled composer control and skips hidden controls at the end', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<AgentInputScrollableChipRow indicatorColor="currentColor">
            <button type="button">Machine</button>
            <button type="button" disabled>Folder</button>
            <button type="button">Mode</button>
            <button type="button" style={{ opacity: 0 }} aria-hidden>Remove folder</button>
        </AgentInputScrollableChipRow>));
        const [machine, , mode] = container.querySelectorAll('button');
        machine!.focus();
        await act(async () => {
            machine!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(mode);
        machine!.focus();
        await act(async () => {
            machine!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(mode);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
