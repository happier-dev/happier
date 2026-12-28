/** @vitest-environment jsdom */
import { createStore } from 'zustand/vanilla';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';
import { KeyboardShortcutHintsShownContext, KeyboardShortcutLabelsContext } from '@/keyboard/shortcutLabels';

installPopoverCommonModuleMocks({ reactNative: async () => vi.importActual('react-native-web') });

const { Text } = await import('react-native');
const { HappierSelectionActionBar } = await import('../../../../../../packages/plugin-ui/src/presentation/interaction/SelectionActionBar');
const { CoreSelectionBarActionHint, CoreSelectionBarOverflowMenu } = await import('./selectionBarPresentation');
const { Tooltip } = await import('@/components/ui/overlays/Tooltip');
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
            root.render(<KeyboardShortcutLabelsContext.Provider value={createStore(() => ({ 'commandPalette.open': 'Ctrl+K' }))}>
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

it('leaves out help that only repeats a verb’s visible words, and keeps the dismiss glyph’s name', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 150, height: 44, top: 100, left: 100, right: 250, bottom: 144, toJSON: () => ({}),
    });
    const tooltip = () => document.body.querySelector('[role="tooltip"]');
    try {
        await act(async () => {
            root.render(<HappierSelectionActionBar visible reducedMotion label="2 selected"
                colors={{ foreground: '#111', primary: { background: '#111', foreground: '#fff' } }}
                host={{ Text: (props) => <Text style={props.style as never}>{props.children}</Text>, ActionHint: CoreSelectionBarActionHint, OverflowMenu: CoreSelectionBarOverflowMenu, renderGlyph: () => null }}
                actions={[{ id: 'export', label: 'Export', testID: 'export-verb', renderIcon: () => null, onPress() {} }]}
                dismiss={{ label: 'Clear selection', testID: 'clear', onPress() {} }} />);
        });
        const verb = container.querySelector<HTMLElement>('[data-testid="export-verb"]')!;
        const clear = container.querySelector<HTMLElement>('[data-testid="clear"]')!;
        expect(verb.textContent).toBe('Export');
        await act(async () => { verb.dispatchEvent(new Event('pointerover', { bubbles: true })); });
        // Longer than a cold hover waits before it shows help.
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 1500)); });
        expect(tooltip()).toBeNull();
        await act(async () => { clear.dispatchEvent(new Event('pointerover', { bubbles: true })); });
        await vi.waitFor(() => expect(tooltip()?.textContent).toContain('Clear selection'), { timeout: 10000 });
    } finally {
        await act(async () => { root.unmount(); });
        container.remove();
        vi.restoreAllMocks();
    }
});

it.each(['2 selected', 'More actions'])('hides the %s tooltip throughout its opened menu', async (name) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 150, height: 44, top: 100, left: 100, right: 250, bottom: 144, toJSON: () => ({}),
    });
    try {
        await act(async () => {
            root.render(<HappierSelectionActionBar visible reducedMotion count={2} label="2 selected" moreLabel="More actions"
                selectAll={{ label: 'Select all', testID: 'select-all-menu-item', onPress() {} }}
                colors={{ foreground: '#111', primary: { background: '#111', foreground: '#fff' } }}
                host={{ Text: (props) => <Text style={props.style as never}>{props.children}</Text>, ActionHint: CoreSelectionBarActionHint, OverflowMenu: CoreSelectionBarOverflowMenu, renderGlyph: () => null }}
                actions={[{ id: 'rare', label: 'Rare action', testID: 'rare-menu-item', placement: 'menu', renderIcon: () => null, onPress() {} }]} />);
        });
        const button = container.querySelector<HTMLElement>(`[role="button"][aria-label="${name}"]`)!;
        expect(button).toBeTruthy();
        // Remain hovered while keyboard activation opens the menu: blur alone cannot dismiss this tooltip.
        await act(async () => { button.dispatchEvent(new Event('pointerover', { bubbles: true })); });
        await vi.waitFor(() => expect(document.body.querySelector('[role="tooltip"]')).not.toBeNull());
        await act(async () => { button.click(); });
        await vi.waitFor(() => expect(document.body.querySelector(`[data-testid="${name === '2 selected' ? 'select-all-menu-item' : 'rare-menu-item'}"]`)).not.toBeNull());
        await vi.waitFor(() => expect(document.body.querySelector('[role="tooltip"]')).toBeNull());
    } finally {
        await act(async () => { root.unmount(); });
        container.remove();
        vi.restoreAllMocks();
    }
});

it('keeps the named destination and selection count when Send moves into More', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 150, height: 44, top: 100, left: 100, right: 250, bottom: 144, toJSON: () => ({}),
    });
    try {
        await act(async () => {
            root.render(<HappierSelectionActionBar visible reducedMotion label="2 selected" moreLabel="More actions"
                colors={{ foreground: '#111', primary: { background: '#111', foreground: '#fff' } }}
                host={{ Text: (props) => <Text style={props.style as never}>{props.children}</Text>, OverflowMenu: CoreSelectionBarOverflowMenu, renderGlyph: () => null }}
                actions={[
                    { id: 'ask', label: 'Ask Agent', emphasis: 'primary', renderIcon: () => null, onPress() {} },
                    { id: 'send', label: 'Send', accessibilityLabel: 'Send 2 messages to a session', testID: 'send-messages', placement: 'menu', renderIcon: () => null, onPress() {} },
                ]} />);
        });
        const more = container.querySelector<HTMLElement>('[aria-label="More actions"]')!;
        await act(async () => { more.click(); });
        const send = await vi.waitFor(() => {
            const row = document.body.querySelector<HTMLElement>('[data-testid="send-messages"]');
            expect(row).not.toBeNull();
            return row;
        });
        expect(send?.textContent).toBe('Send');
        expect(send?.getAttribute('aria-label')).toBe('Send 2 messages to a session');
    } finally {
        await act(async () => { root.unmount(); });
        container.remove();
        vi.restoreAllMocks();
    }
});

it('replaces a focused tooltip with held-key badges and restores help after releasing the modifier', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let shown = false;
    const listeners = new Set<() => void>();
    const source = { subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, getState: () => shown };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 150, height: 44, top: 100, left: 100, right: 250, bottom: 144, toJSON: () => ({}),
    });
    try {
        await act(async () => {
            root.render(<KeyboardShortcutHintsShownContext.Provider value={source}>
                <KeyboardShortcutLabelsContext.Provider value={createStore(() => ({ 'commandPalette.open': 'Ctrl+K' }))}>
                    <Tooltip label="Open commands" shortcutCommandId="commandPalette.open" testID="command-hint"><Text>Commands</Text></Tooltip>
                </KeyboardShortcutLabelsContext.Provider>
            </KeyboardShortcutHintsShownContext.Provider>);
        });
        const trigger = container.querySelector<HTMLElement>('[data-testid="command-hint"]')!;
        await act(async () => { trigger.focus(); });
        await vi.waitFor(() => expect(document.body.querySelector('[role="tooltip"]')).not.toBeNull());
        await act(async () => { shown = true; listeners.forEach(listener => listener()); });
        expect(document.body.querySelector('[data-testid="command-hint-key-hint"]')).not.toBeNull();
        expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
        await act(async () => { shown = false; listeners.forEach(listener => listener()); });
        expect(document.body.querySelector('[data-testid="command-hint-key-hint"]')).toBeNull();
        await vi.waitFor(() => expect(document.body.querySelector('[role="tooltip"]')).not.toBeNull());
    } finally {
        await act(async () => { root.unmount(); });
        container.remove();
        vi.restoreAllMocks();
    }
});

it('hides a held verb tooltip until its placement menu closes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 150, height: 44, top: 100, left: 100, right: 250, bottom: 144, toJSON: () => ({}),
    });
    function Scene() {
        const [held, setHeld] = React.useState(false);
        return <><HappierSelectionActionBar visible reducedMotion label="2 selected"
            colors={{ foreground: '#111', primary: { background: '#111', foreground: '#fff' } }}
            host={{ Text: (props) => <Text style={props.style as never}>{props.children}</Text>, ActionHint: CoreSelectionBarActionHint, OverflowMenu: CoreSelectionBarOverflowMenu, renderGlyph: () => null }}
            actions={[{ id: 'copy', label: 'Copy', testID: 'held-copy', hintHidden: held, shortcutCommandId: 'commandPalette.open',
                renderIcon: () => null, onPress() {}, onLongPress: () => setHeld(true) }]} />
            {held ? <button data-testid="close-held-menu" onClick={() => setHeld(false)}>Close placement menu</button> : null}</>;
    }
    try {
        await act(async () => { root.render(<Scene />); });
        const button = container.querySelector<HTMLElement>('[data-testid="held-copy"]')!;
        await act(async () => { button.dispatchEvent(new Event('pointerover', { bubbles: true })); });
        await vi.waitFor(() => expect(document.body.querySelector('[role="tooltip"]')).not.toBeNull());
        await act(async () => { button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); });
        expect(container.querySelector('[data-testid="close-held-menu"]')).not.toBeNull();
        expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
        await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="close-held-menu"]')!.click(); });
        await vi.waitFor(() => expect(document.body.querySelector('[role="tooltip"]')).not.toBeNull());
    } finally {
        await act(async () => { root.unmount(); });
        container.remove();
        vi.restoreAllMocks();
    }
});
