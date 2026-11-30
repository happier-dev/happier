/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';
import { KeyboardShortcutLabelsContext } from '@/keyboard/shortcutLabels';

installPopoverCommonModuleMocks({ reactNative: async () => vi.importActual('react-native-web') });

const { Text } = await import('react-native');
const { HappierSelectionActionBar } = await import('../../../../../../packages/plugin-ui/src/presentation/interaction/SelectionActionBar');
const { CoreSelectionBarActionHint, CoreSelectionBarOverflowMenu } = await import('./selectionBarPresentation');
await import('@/components/ui/overlays/AnchoredTooltip');

it('shows the labeled selection verb and current shortcut on keyboard focus without another tab stop', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    window.dispatchEvent(new Event('resize'));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 150, height: 44, top: 100, left: 100, right: 250, bottom: 144, toJSON: () => ({}),
    });
    try {
        await act(async () => {
            root.render(<KeyboardShortcutLabelsContext.Provider value={{ 'commandPalette.open': 'Ctrl+K' }}>
                <HappierSelectionActionBar visible reducedMotion label="2 selected" accessibilityLabel="Selection"
                    colors={{ foreground: '#111', primary: { background: '#111', foreground: '#fff' } }}
                    host={{ Text: (props) => <Text style={props.style as never}>{props.children}</Text>, ActionHint: CoreSelectionBarActionHint, OverflowMenu: CoreSelectionBarOverflowMenu, renderGlyph: () => null }}
                    actions={[{ id: 'copy', label: 'Copy', renderIcon: () => null, onPress: () => {},
                        shortcutCommandId: 'commandPalette.open', testID: 'copy-selection' }]} />
            </KeyboardShortcutLabelsContext.Provider>);
        });
        const button = container.querySelector<HTMLElement>('[data-testid="copy-selection"]');
        expect(button?.textContent).toBe('Copy');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        await act(async () => { button?.focus(); });
        expect(document.activeElement).toBe(button);
        await vi.waitFor(() => expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain('Copy (Ctrl+K)'));
        expect(container.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
        await act(async () => { button?.blur(); });
        expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
        // Returning by keyboard must work even if the pointer has not moved off a previously pressed verb.
        await act(async () => {
            button?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            button?.focus();
        });
        expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
        await act(async () => { button?.blur(); });
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        await act(async () => { button?.focus(); });
        await vi.waitFor(() => expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain('Copy (Ctrl+K)'));
    } finally {
        await act(async () => { root.unmount(); });
        container.remove();
        vi.restoreAllMocks();
    }
});
