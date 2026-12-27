import { createStore } from 'zustand/vanilla';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { Platform } from 'react-native';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

describe('KeyHint', () => {
    it('does not subscribe to held-modifier hints on native', async () => {
        const { HeldKeyboardCommandHint } = await import('./KeyHint');
        const { KeyboardShortcutHintsShownContext } = await import('@/keyboard/shortcutLabels');
        const subscribe = vi.fn(() => () => {});
        const os = Platform.OS;
        Platform.OS = 'android';
        try {
            const screen = await renderScreen(<KeyboardShortcutHintsShownContext.Provider value={{ subscribe, getState: () => false }}>
                <HeldKeyboardCommandHint commandId="commandPalette.open" />
            </KeyboardShortcutHintsShownContext.Provider>);
            await screen.unmount();
            expect(subscribe).not.toHaveBeenCalled();
        } finally { Platform.OS = os; }
    });

    it('renders a decorative keyboard hint without press handlers', async () => {
        const { KeyHint } = await import('./KeyHint');

        const screen = await renderScreen(<KeyHint label="⌘N" testID="key-hint" />);
        const node = screen.findByTestId('key-hint');

        expect(node).not.toBeNull();
        expect(node?.props.accessibilityLabel).toBe('⌘N');
        expect(node?.props.onPress).toBeUndefined();
        expect(screen.getTextContent()).toContain('⌘N');
    });

    it.each([
        ['MacIntel', 'Ctrl+1', '⌃1'],
        ['MacIntel', 'Option+F', '⌥F'],
        ['Win32', 'Ctrl+1', 'Ctrl+1'],
        ['Linux x86_64', 'Alt+F', 'Alt+F'],
    ])('shows the menu shortcut for %s with its spoken label intact (%s)', async (platform, label, face) => {
        const { KeyHint } = await import('./KeyHint');
        vi.stubGlobal('navigator', { platform });
        try {
            const screen = await renderScreen(<KeyHint label={label} tone="menu" testID="shortcut" />);
            expect(screen.getTextContent()).toBe(face);
            expect(screen.findByTestId('shortcut')?.props.accessibilityLabel).toBe(label);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('draws arrows, Return and Escape as their keycap faces wherever a key is shown (shortcut sheet KB1)', async () => {
        const { KeyHint } = await import('./KeyHint');

        const screen = await renderScreen(<>
            <KeyHint label="ArrowDown" testID="down" />
            <KeyHint label="Enter" testID="enter" />
            <KeyHint label="Escape" testID="escape" />
        </>);

        expect(screen.findByTestId('down:label')?.props.children).toBe('↓');
        expect(screen.findByTestId('enter:label')?.props.children).toBe('↵');
        expect(screen.findByTestId('escape:label')?.props.children).toBe('Esc');
    });

    it('draws a resolved shortcut as one keycap per key with a keyboard, and nothing on a touch screen (Search rows)', async () => {
        const { KeyboardShortcutHint } = await import('./KeyHint');
        vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
        vi.stubGlobal('navigator', { maxTouchPoints: 0 });
        const keyboard = await renderScreen(<KeyboardShortcutHint label="Alt+N" testID="row-key" />);
        expect(keyboard.findByTestId('row-key')?.props.accessibilityLabel).toBe('Alt+N');
        // Caps per key, never one "Alt+N" cap.
        expect(keyboard.getTextContent()).not.toContain('+');
        expect(keyboard.getTextContent()).toContain('N');

        vi.stubGlobal('navigator', { maxTouchPoints: 5 });
        const touch = await renderScreen(<KeyboardShortcutHint label="Alt+N" testID="row-key" />);
        // The hint component stays mounted and draws nothing.
        expect(touch.getTextContent()).toBe('');
        vi.unstubAllGlobals();
    });

    it('renders nothing when disabled', async () => {
        const { KeyHint } = await import('./KeyHint');

        const screen = await renderScreen(<KeyHint label="esc-disabled-marker" enabled={false} testID="key-disabled" />);

        expect(screen.getTextContent()).not.toContain('esc-disabled-marker');
    });

    it('shows held-modifier badges for chords, keeping plain Escape and literal plus unbadged', async () => {
        const { HeldKeyboardCommandHint } = await import('./KeyHint');
        const { KeyboardShortcutHintsShownContext, KeyboardShortcutLabelsContext } = await import('@/keyboard/shortcutLabels');
        const shown = { subscribe: () => () => {}, getState: () => true };
        for (const label of ['Escape', '+', 'Ctrl+Shift+C', 'Cmd+Shift+C', '⇧⌘C', 'Alt+C']) {
            const screen = await renderScreen(<KeyboardShortcutHintsShownContext.Provider value={shown}>
                <KeyboardShortcutLabelsContext.Provider value={createStore(() => ({ 'commandPalette.open': label }))}>
                    <HeldKeyboardCommandHint commandId="commandPalette.open" testID="held" />
                </KeyboardShortcutLabelsContext.Provider>
            </KeyboardShortcutHintsShownContext.Provider>);
            expect(screen.findHostByTestId('held') !== null, label).toBe(label !== 'Escape' && label !== '+');
        }
    });

    // A bar floating at the bottom of its page has content right under it: its held keys straddle the upper edge.
    it('puts the held key badge on the control\'s upper edge where help opens above, and the lower edge by default', async () => {
        const { HeldKeyboardCommandHint } = await import('./KeyHint');
        const { HelpTextSideContext } = await import('@/components/ui/overlays/helpTextSide');
        const { KeyboardShortcutHintsShownContext, KeyboardShortcutLabelsContext } = await import('@/keyboard/shortcutLabels');
        const { StyleSheet } = await import('react-native');
        const shown = { subscribe: () => () => {}, getState: () => true };
        const labels = { 'transcript.selection.copy': 'Alt+Shift+C' };
        const edgeOf = async (side: 'above' | 'below') => {
            const screen = await renderScreen(<KeyboardShortcutHintsShownContext.Provider value={shown}>
                <KeyboardShortcutLabelsContext.Provider value={createStore(() => (labels))}>
                    <HelpTextSideContext.Provider value={side}>
                        <HeldKeyboardCommandHint commandId="transcript.selection.copy" testID="held" />
                    </HelpTextSideContext.Provider>
                </KeyboardShortcutLabelsContext.Provider>
            </KeyboardShortcutHintsShownContext.Provider>);
            const badge = screen.findByTestId('held');
            expect(badge).not.toBeNull();
            const edge = StyleSheet.flatten(badge!.parent!.props.style) as { top?: number; bottom?: number };
            return { top: edge.top, bottom: edge.bottom };
        };
        expect(await edgeOf('above')).toEqual({ top: 0, bottom: undefined });
        expect(await edgeOf('below')).toEqual({ top: undefined, bottom: 0 });
    });
});
