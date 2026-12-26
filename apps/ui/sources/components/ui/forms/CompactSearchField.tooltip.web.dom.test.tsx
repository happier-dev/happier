/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { TOOLTIP_OPEN_DELAY_MS } from '@/components/ui/overlays/tooltipTiming';
import { installFormsCommonModuleMocks } from './formsTestHelpers';

installFormsCommonModuleMocks({ reactNative: async () => vi.importActual('react-native-web') });

const { CompactSearchField } = await import('./CompactSearchField');
const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');

it('opens search help on pointer hover and keeps it closed when the input gets focus', async () => {
    // JSDOM does not lay out the anchor. Give the real portal a measurable viewport and anchor.
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024);
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(768);
    window.dispatchEvent(new Event('resize'));
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(100, 100, 160, 32),
    );
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const help = () => document.body.querySelector('[role="tooltip"]');
    try {
        await act(async () => {
            root.render(<KeyboardShortcutProvider handlers={{}}>
                <CompactSearchField testID="search" value="pantry" onChangeText={() => {}} placeholder="Search the catalog" />
            </KeyboardShortcutProvider>);
        });
        const input = container.querySelector<HTMLInputElement>('[data-testid="search"]');
        if (!input) throw new Error('Search input is missing');

        await act(async () => {
            input.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
        });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, TOOLTIP_OPEN_DELAY_MS));
        });
        await vi.waitFor(async () => {
            await act(async () => { await new Promise(requestAnimationFrame); });
            expect(help()?.textContent).toContain('Search the catalog');
        });
        await act(async () => {
            input.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
        });
        expect(help()).toBeNull();

        const clear = container.querySelector('[data-testid="search.clear"]');
        if (!clear) throw new Error('Clear control is missing');
        await act(async () => {
            clear.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
        });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, TOOLTIP_OPEN_DELAY_MS));
        });
        await act(async () => { await new Promise(requestAnimationFrame); });
        expect(help()).toBeNull();

        await act(async () => { input.focus(); });
        expect(document.activeElement).toBe(input);
        await act(async () => { await new Promise(requestAnimationFrame); });
        expect(help()).toBeNull();
    } finally {
        await act(async () => { root.unmount(); });
        container.remove();
        bounds.mockRestore();
        height.mockRestore();
        width.mockRestore();
    }
});
