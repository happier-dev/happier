/** @vitest-environment jsdom */
import { createStore } from 'zustand/vanilla';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HeldKeyboardCommandHint } from './KeyHint';
import { KeyboardShortcutHintsShownContext, KeyboardShortcutLabelsContext } from '@/keyboard/shortcutLabels';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps a retained hidden control’s held hint hidden', async () => {
    const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return this.closest('[hidden]') ? new DOMRect() : new DOMRect(100, 100, 114, 20);
    });
    const container = document.createElement('div'); document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<KeyboardShortcutHintsShownContext.Provider value={{ subscribe: () => () => {}, getState: () => true }}>
            <KeyboardShortcutLabelsContext.Provider value={createStore(() => ({ 'app.destination:sessions': 'Ctrl+Alt+Shift+1' }))}>
                <div hidden><HeldKeyboardCommandHint commandId="app.destination:sessions" /></div>
            </KeyboardShortcutLabelsContext.Provider>
        </KeyboardShortcutHintsShownContext.Provider>));
        const badge = document.querySelector<HTMLElement>('[data-held-key-hint]')!;
        expect(getComputedStyle(badge).display).toBe('none');
    } finally { await act(async () => root.unmount()); container.remove(); rects.mockRestore(); }
});

it('keeps held hints at either viewport edge readable outside clipped controls', async () => {
    const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.style.overflow === 'hidden') return new DOMRect(0, 0, 56, 500);
        const x = this.textContent?.includes('1') ? -29 : window.innerWidth - 30;
        const shift = Number(/translateX\(([-.\d]+)px\)/.exec(this.style.transform)?.[1] ?? 0);
        return new DOMRect(x + shift, 100, 114, 20);
    });
    const container = document.createElement('div'); container.style.overflow = 'hidden'; document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<KeyboardShortcutHintsShownContext.Provider value={{ subscribe: () => () => {}, getState: () => true }}>
            <KeyboardShortcutLabelsContext.Provider value={createStore(() => ({ 'app.destination:sessions': 'Ctrl+Alt+Shift+1', 'app.destination:projects': 'Ctrl+Alt+Shift+4' }))}>
                <div><HeldKeyboardCommandHint commandId="app.destination:sessions" /></div>
                <div><HeldKeyboardCommandHint commandId="app.destination:projects" /></div>
            </KeyboardShortcutLabelsContext.Provider>
        </KeyboardShortcutHintsShownContext.Provider>));
        const badges = [...document.querySelectorAll<HTMLElement>('[data-held-key-hint]')];
        expect(badges).toHaveLength(2);
        for (const badge of badges) {
            expect(badge.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
            expect(badge.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
            for (let parent = badge.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
                if (parent.style.overflow !== 'hidden') continue;
                expect(badge.getBoundingClientRect().right).toBeLessThanOrEqual(parent.getBoundingClientRect().right);
            }
        }
    } finally { await act(async () => root.unmount()); container.remove(); rects.mockRestore(); }
});
